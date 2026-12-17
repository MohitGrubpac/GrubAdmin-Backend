import { createHandlers } from "@/utils/hono-factory";
import { insertTelemetryBulk } from "@/db/actions/telemetry.action";
import type { APIResponse } from "@/types/api/api-response";

export const ingestTelemetryBulkHandler = createHandlers(async (c) => {
	const body = await c.req.json();

	const records = body?.records;

	if (!Array.isArray(records) || records.length === 0) {
		return c.json<APIResponse<null>>(
			{ success: false, code: 400, error: "`records` must be a non-empty array" },
			{ status: 400 },
		);
	}

	for (let i = 0; i < records.length; i++) {
		const r = records[i];
		if (!r?.source || typeof r.source !== "string") {
			return c.json<APIResponse<null>>(
				{ success: false, code: 400, error: `records[${i}].source is required and must be a string` },
				{ status: 400 },
			);
		}
		if (!r?.event || typeof r.event !== "string") {
			return c.json<APIResponse<null>>(
				{ success: false, code: 400, error: `records[${i}].event is required and must be a string` },
				{ status: 400 },
			);
		}
		if (r.payload === undefined || r.payload === null) {
			return c.json<APIResponse<null>>(
				{ success: false, code: 400, error: `records[${i}].payload is required` },
				{ status: 400 },
			);
		}
	}

	const result = await insertTelemetryBulk(records);

	return c.json<APIResponse<typeof result>>(
		{ success: true, code: 201, message: `${result.inserted} telemetry record(s) stored`, data: result },
		{ status: 201 },
	);
});
