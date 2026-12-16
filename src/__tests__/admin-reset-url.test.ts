import { expect, mock, test } from "bun:test";
import { Hono } from "hono";

const email = "admin+reset@example.org";
const sendEmail = mock(async (_message: { text: string }) => {});
const updateAdmin = mock(async () => {});
let saved: { otp: string; is_password_reset: boolean } | undefined;
mock.module("@/services", () => ({ services: { mailer: { sendEmail } } }));
mock.module("@/db/actions/admin.actions.ts", () => ({
	getUniqueAdmin: async () => ({ type: "admin", user: { status: "active" } }),
	updateAdmin,
}));
mock.module("@/db/actions/otp.actions.ts", () => ({
	saveOtp: async (record: typeof saved) => { saved = record; return { otp_id: "123456" }; },
	getSavedOtp: async () => saved,
	compareOtp: async (value: string, stored: string) => value === stored,
	deleteSavedOtp: async () => { saved = undefined; },
}));
mock.module("@/db/actions/otp-attempt.actions.ts", () => ({
	isOtpAttemptLocked: async () => false, incrementOtpAttempt: mock(),
	resetOtpAttempt: mock(), getOtpLockoutRemaining: mock(),
}));

const { sentResetPasswordOtpHandler } = await import("@/modules/admin/handlers/auth/send-reset-password-otp.handler");
const { confirmResetPasswordHandler } = await import("@/modules/admin/handlers/auth/confirm-reset-password.handler");
const app = new Hono().post("/send", ...sentResetPasswordOtpHandler).post("/confirm", ...confirmResetPasswordHandler);
app.onError((err, c) => c.json({}, "code" in err && err.code === 503 ? 503 : 400));

function configure(origin?: string) {
	mock.module("@/configs/env.ts", () => ({
		ADMIN_FRONTEND_URL: origin, DELIVERY_FRONTEND_URL: "https://fleet.example.org",
		FRONTEND_URL: "https://legacy.example.org", MAIL: "sender@example.org",
	}));
}
function request(path: string, otp?: string) {
	return app.request(path, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email, otp, password: "Sample!123" }),
	});
}

test("Admin email uses the configured origin and the issued token works at confirmation", async () => {
	for (const origin of ["https://office.example.org", "https://custom.example.net:8443"]) {
		configure(origin + "/");
		expect((await request("/send")).status).toBe(200);
		const url = new URL(sendEmail.mock.calls.at(-1)![0].text.split("\n")[1]!);
		expect(url.origin).toBe(origin);
		expect(url.pathname).toBe("/reset-password");
		expect(url.searchParams.get("email")).toBe(email);
		expect(url.searchParams.get("link_id")).toBe("123456");
		const token = url.searchParams.get("token")!;
		expect(token).toMatch(/^[a-f0-9]{64}$/);
		expect(saved?.otp).toBe(token);
		expect((await request("/confirm", token)).status).toBe(200);
		expect(saved).toBeUndefined();
	}
	expect(updateAdmin).toHaveBeenCalledTimes(2);
});

test("Admin keeps four-digit OTP support and rejects malformed tokens", async () => {
	saved = { otp: "1234", is_password_reset: true };
	expect((await request("/confirm", "1234")).status).toBe(200);
	for (const otp of ["12345", "z".repeat(64), "a".repeat(63)]) {
		saved = { otp, is_password_reset: true };
		expect((await request("/confirm", otp)).status).toBe(400);
	}
});

test("Admin rejects invalid origins without saving or mailing", async () => {
	saved = undefined;
	const sent = sendEmail.mock.calls.length;
	for (const origin of [undefined, "", "http://example.org", "https://u:p@example.org",
		"https://example.org/path", "https://example.org?query", "https://example.org#fragment"]) {
		configure(origin);
		expect((await request("/send")).status).toBe(503);
	}
	expect(saved).toBeUndefined();
	expect(sendEmail.mock.calls.length).toBe(sent);
});
