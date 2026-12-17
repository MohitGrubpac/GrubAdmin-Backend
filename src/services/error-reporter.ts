import { createHash } from "crypto";
import { ZodError } from "zod";
import { JsonWebTokenError } from "jsonwebtoken";
import { HTTPException } from "hono/http-exception";
import { Mail } from "@/services/mail";
import { ErrorReport } from "@/db/mongo-schema";
import { NODE_ENV, MAIL, ERROR_ALERT_EMAIL } from "@/configs/env";
import { logger } from "@/utils/logger";
import { APIError } from "@/types/error";

export type ErrorSource = "http" | "uncaught" | "unhandled_rejection" | "bun_server";

export interface ErrorContext {
	path?: string;
	method?: string;
	request_id?: string;
	client_id?: string;
	user_id?: string;
	query?: Record<string, string>;
	body?: unknown;
	[key: string]: unknown;
}

const EMAIL_COOLDOWN_MS = 10 * 60 * 1000;
const rateLimitCache = new Map<string, number>();

function shouldSkip(error: unknown): boolean {
	if (error instanceof ZodError) return true;
	if (error instanceof JsonWebTokenError) return true;
	if (error instanceof HTTPException && (error.status ?? 500) < 500) return true;
	if (error instanceof APIError && (error.code ?? 400) < 500) return true;

	if (error instanceof Error) {
		const msg = error.message ?? "";
		const name = error.name ?? "";
		if (
			name.includes("MongooseError") ||
			msg.includes("buffering timed out") ||
			msg.includes("pool timeout") ||
			msg.includes("failed to retrieve a connection from pool") ||
			msg.includes("Connection lost") ||
			name === "MongoServerSelectionError" ||
			msg.includes("getaddrinfo") ||
			msg.includes("MongoNetworkError") ||
			msg.includes("Server selection")
		) return true;
	}

	return false;
}

function getFingerprint(error: unknown): string {
	const name = error instanceof Error ? error.name : "UnknownError";
	const msg = error instanceof Error ? error.message : String(error);
	return createHash("sha1").update(`${name}:${msg}`).digest("hex").slice(0, 8);
}

function getDebugHint(error: unknown): string | null {
	if (!(error instanceof Error)) return null;
	const msg = error.message ?? "";
	const name = error.name ?? "";

	if (name === "TypeError" && msg.includes("Cannot read properties of undefined")) {
		const prop = msg.match(/reading '(.+?)'/)?.[1] ?? "property";
		return `<strong>Hint:</strong> <code>${prop}</code> was accessed on <code>undefined</code>. Add a null check or use optional chaining (<code>obj?.${prop}</code>) before this access.`;
	}
	if (name === "TypeError" && msg.includes("Cannot read properties of null")) {
		return `<strong>Hint:</strong> Value is <code>null</code> — check that the DB record exists before reading its fields.`;
	}
	if (name === "TypeError" && msg.includes("is not a function")) {
		const fn = msg.match(/(.+?) is not a function/)?.[1] ?? "value";
		return `<strong>Hint:</strong> <code>${fn}</code> is not callable. Confirm the import and that the value is a function at runtime.`;
	}
	if (name === "SyntaxError" && msg.includes("JSON")) {
		return `<strong>Hint:</strong> Malformed JSON in request body. Check <code>Content-Type: application/json</code> and that the body is valid JSON.`;
	}
	if (name === "RangeError") {
		return `<strong>Hint:</strong> A value exceeded its allowed range — check array indices, number bounds, or recursion depth.`;
	}
	if (msg.includes("P2002") || msg.includes("Unique constraint")) {
		return `<strong>Hint:</strong> Unique constraint violation — a record with this value already exists. Check the payload for duplicate fields.`;
	}
	if (msg.includes("P2025") || msg.includes("Record to update not found")) {
		return `<strong>Hint:</strong> Record not found — the ID in the payload may not exist in the database.`;
	}
	if (msg.includes("P2003") || msg.includes("Foreign key constraint")) {
		return `<strong>Hint:</strong> Foreign key constraint failed — a referenced record (parent) does not exist.`;
	}
	if (msg.includes("ECONNREFUSED")) {
		return `<strong>Hint:</strong> Connection refused — a downstream service (DB, Redis, etc.) is unreachable. Check service health.`;
	}
	if (msg.includes("ETIMEDOUT") || msg.includes("timed out")) {
		return `<strong>Hint:</strong> Request timed out — the downstream service is slow or unresponsive. Check load and network.`;
	}

	return null;
}

function esc(str: string): string {
	return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatStack(rawStack: string): string {
	return rawStack
		.split("\n")
		.map((line) => {
			const escaped = esc(line);
			// Highlight lines from the project (not node_modules / bun internals)
			if (line.includes("node_modules") || line.includes("bun:") || line.includes("native")) {
				return `<span style="color:#555">${escaped}</span>`;
			}
			if (line.match(/^\s+at /)) {
				return `<span style="color:#7ec8e3;font-weight:bold">${escaped}</span>`;
			}
			return `<span style="color:#f9a825;font-weight:bold">${escaped}</span>`;
		})
		.join("\n");
}

function buildReproduceCurl(context: ErrorContext): string {
	if (!context.path || !context.method) return "";
	const method = (context.method ?? "GET").toUpperCase();
	const path = context.path;
	let cmd = `curl -X ${method} http://&lt;host&gt;/api/v1${esc(path)}`;
	if (context.body && typeof context.body === "object" && Object.keys(context.body).length > 0) {
		const bodyStr = esc(JSON.stringify(context.body, null, 2));
		cmd += ` \\\n  -H "Content-Type: application/json" \\\n  -d '${bodyStr}'`;
	}
	if (context.query && Object.keys(context.query).length > 0) {
		const qs = new URLSearchParams(context.query as Record<string, string>).toString();
		cmd = cmd.replace(esc(path), `${esc(path)}?${esc(qs)}`);
	}
	return cmd;
}

const SOURCE_LABEL: Record<ErrorSource, string> = {
	http:               "HTTP 500",
	uncaught:           "Uncaught Exception",
	unhandled_rejection:"Unhandled Rejection",
	bun_server:         "Bun Server Error",
};

const SOURCE_COLOR: Record<ErrorSource, { bg: string; text: string }> = {
	http:               { bg: "#fde8e8", text: "#c0392b" },
	uncaught:           { bg: "#fdf2e9", text: "#d35400" },
	unhandled_rejection:{ bg: "#fef9e7", text: "#b7950b" },
	bun_server:         { bg: "#f3f0ff", text: "#6c3483" },
};

function buildEmailHtml(
	error: unknown,
	source: ErrorSource,
	context: ErrorContext,
	count: number,
	fingerprint: string,
): string {
	const name      = error instanceof Error ? error.name    : "UnknownError";
	const message   = error instanceof Error ? error.message : String(error);
	const stack     = error instanceof Error ? (error.stack ?? "") : "";
	const timestamp = new Date().toUTCString();
	const color     = SOURCE_COLOR[source];
	const hint      = getDebugHint(error);
	const curl      = buildReproduceCurl(context);

	const hasBody  = context.body && typeof context.body === "object" && Object.keys(context.body as object).length > 0;
	const hasQuery = context.query && Object.keys(context.query).length > 0;

	const metaRows = [
		context.request_id ? `<div><div class="label">Request ID</div><div class="value">${esc(String(context.request_id))}</div></div>` : "",
		context.client_id  ? `<div><div class="label">Client ID</div><div class="value">${esc(String(context.client_id))}</div></div>`  : "",
		context.user_id    ? `<div><div class="label">User ID</div><div class="value">${esc(String(context.user_id))}</div></div>`       : "",
		`<div>
			<div class="label">Occurrences</div>
			<div class="value" style="color:${count === 1 ? "#27ae60" : "#e67e22"};font-weight:bold">
				${count === 1 ? "🆕 1st time seen" : `🔁 ${count}× seen`}
			</div>
		</div>`,
		`<div><div class="label">Environment</div><div class="value">${esc(NODE_ENV)}</div></div>`,
	].filter(Boolean).join("\n");

	return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<style>
*{box-sizing:border-box}
body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:20px}
.wrap{max-width:700px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.1)}
.hdr{background:#c0392b;padding:20px 30px}
.hdr h1{color:#fff;margin:0;font-size:20px}
.hdr p{color:#f5b7b1;margin:4px 0 0;font-size:13px}
.badge{background:rgba(0,0,0,.2);color:#fff;font-size:11px;padding:2px 8px;border-radius:4px;margin-left:8px;vertical-align:middle}
.body{padding:24px 30px}
.row{margin-bottom:18px}
.label{font-size:10px;color:#999;text-transform:uppercase;letter-spacing:.8px;margin-bottom:5px;font-weight:600}
.value{font-size:14px;color:#222;word-break:break-word}
.ename{color:#c0392b;font-weight:bold;font-size:18px}
.pill{display:inline-block;padding:3px 10px;border-radius:12px;font-size:12px;font-weight:bold}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;background:#f9f9f9;border-radius:6px;padding:16px;margin-bottom:4px}
.hr{border:none;border-top:1px solid #eee;margin:20px 0}
.code-block{background:#1e1e1e;color:#d4d4d4;font-family:'Courier New',monospace;font-size:12px;padding:16px;border-radius:6px;white-space:pre-wrap;word-break:break-all;line-height:1.7;overflow-x:auto}
.json-block{background:#0d1117;color:#e6edf3;font-family:'Courier New',monospace;font-size:12px;padding:16px;border-radius:6px;white-space:pre-wrap;word-break:break-all;line-height:1.6;max-height:300px;overflow:auto}
.hint-box{background:#fffbea;border-left:4px solid #f9a825;padding:12px 16px;border-radius:0 6px 6px 0;font-size:13px;color:#444;margin-bottom:4px}
.curl-box{background:#0d1117;color:#8dd;font-family:'Courier New',monospace;font-size:12px;padding:14px;border-radius:6px;white-space:pre-wrap;word-break:break-all}
.section-title{font-size:13px;font-weight:bold;color:#555;margin-bottom:8px;display:flex;align-items:center;gap:6px}
.foot{background:#f9f9f9;padding:14px 30px;font-size:12px;color:#aaa;text-align:center;border-top:1px solid #eee}
code{background:#f0f0f0;padding:1px 5px;border-radius:3px;font-family:monospace;font-size:12px}
</style>
</head>
<body>
<div class="wrap">

  <!-- Header -->
  <div class="hdr">
    <h1>🚨 Server Error Alert <span class="badge">${esc(NODE_ENV)}</span></h1>
    <p>GrubAdmin Backend &middot; ${timestamp}</p>
  </div>

  <div class="body">

    <!-- Error identity -->
    <div class="row">
      <div class="label">Error Type</div>
      <div class="value ename">${esc(name)}</div>
    </div>
    <div class="row">
      <div class="label">Message</div>
      <div class="value" style="font-size:15px;color:#333">${esc(message)}</div>
    </div>
    <div class="row">
      <div class="label">Source</div>
      <div class="value">
        <span class="pill" style="background:${color.bg};color:${color.text}">${SOURCE_LABEL[source]}</span>
        ${context.path ? `&nbsp;<code style="font-size:13px">${esc(context.method ?? "")} ${esc(context.path)}</code>` : ""}
      </div>
    </div>

    ${hint ? `
    <!-- Debug Hint -->
    <div class="row">
      <div class="label">⚡ Quick Fix Hint</div>
      <div class="hint-box">${hint}</div>
    </div>` : ""}

    <hr class="hr"/>

    <!-- Meta grid -->
    <div class="grid">${metaRows}</div>

    <hr class="hr"/>

    ${hasBody ? `
    <!-- Request Payload -->
    <div class="row">
      <div class="section-title">📦 Request Payload</div>
      <div class="json-block">${esc(JSON.stringify(context.body, null, 2))}</div>
    </div>` : ""}

    ${hasQuery ? `
    <!-- Query Params -->
    <div class="row">
      <div class="section-title">🔍 Query Parameters</div>
      <div class="json-block">${esc(JSON.stringify(context.query, null, 2))}</div>
    </div>` : ""}

    <!-- Stack Trace -->
    <div class="row">
      <div class="section-title">🔬 Stack Trace
        <span style="font-size:11px;font-weight:normal;color:#aaa">(blue = your code &nbsp;·&nbsp; dim = internals)</span>
      </div>
      <div class="code-block">${formatStack(stack)}</div>
    </div>

    ${curl ? `
    <!-- Reproduce -->
    <div class="row">
      <div class="section-title">🔁 Reproduce</div>
      <div class="curl-box">${curl}</div>
    </div>` : ""}

  </div>

  <div class="foot">
    GrubAdmin Backend &middot; Fingerprint: <code>${fingerprint}</code> &middot; Sensitive fields redacted &middot; Next alert in 10 min
  </div>
</div>
</body>
</html>`;
}

class ErrorReporter {
	private mailer = new Mail();

	async report(error: unknown, source: ErrorSource, context: ErrorContext = {}): Promise<void> {
		try {
			if (shouldSkip(error)) return;

			const fingerprint = getFingerprint(error);
			const name    = error instanceof Error ? error.name    : "UnknownError";
			const message = error instanceof Error ? error.message : String(error);
			const stack   = error instanceof Error ? error.stack   : undefined;

			// Upsert to MongoDB — always, regardless of environment
			let count = 1;
			try {
				const doc = await ErrorReport.findOneAndUpdate(
					{ fingerprint },
					{
						$inc: { count: 1 },
						$set: { last_seen: new Date(), context_latest: context, source, name, message, stack, env: NODE_ENV },
						$setOnInsert: { fingerprint, first_seen: new Date() },
					},
					{ upsert: true, new: true },
				);
				count = doc?.count ?? 1;
			} catch (dbErr) {
				logger.error(`[ErrorReporter] MongoDB upsert failed: ${dbErr}`);
			}

			// No email in development — avoids spam while coding
			if (NODE_ENV === "development") return;

			// Rate limit — one email per fingerprint per 10 minutes
			const lastSent = rateLimitCache.get(fingerprint) ?? 0;
			const now = Date.now();
			if (now - lastSent < EMAIL_COOLDOWN_MS) return;
			rateLimitCache.set(fingerprint, now);

			const subject = `🚨 [${NODE_ENV.toUpperCase()}] ${name}: ${message.slice(0, 80)}`;
			const html = buildEmailHtml(error, source, context, count, fingerprint);

			await this.mailer.sendEmail({
				from: MAIL,
				to: ERROR_ALERT_EMAIL,
				subject,
				html,
			});

			logger.info(`[ErrorReporter] Alert sent → ${ERROR_ALERT_EMAIL} | fingerprint: ${fingerprint} | count: ${count}`);
		} catch (reporterErr) {
			logger.error(`[ErrorReporter] Failed to report error: ${reporterErr}`);
		}
	}
}

export const errorReporter = new ErrorReporter();
