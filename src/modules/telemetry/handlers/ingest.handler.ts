import { createHandlers } from "@/utils/hono-factory";
import { insertTelemetry } from "@/db/actions/telemetry.action";
import type { APIResponse } from "@/types/api/api-response";

export const ingestTelemetryHandler = createHandlers(async (c) => {
	const body = await c.req.json();

	const { source, event, payload, timestamp } = body ?? {};

	if (!source || typeof source !== "string") {
		return c.json<APIResponse<null>>(
			{ success: false, code: 400, error: "`source` is required and must be a string" },
			{ status: 400 },
		);
	}

	if (!event || typeof event !== "string") {
		return c.json<APIResponse<null>>(
			{ success: false, code: 400, error: "`event` is required and must be a string" },
			{ status: 400 },
		);
	}

	if (payload === undefined || payload === null) {
		return c.json<APIResponse<null>>(
			{ success: false, code: 400, error: "`payload` is required" },
			{ status: 400 },
		);
	}

	const doc = await insertTelemetry({ source, event, payload, timestamp });

	return c.json<APIResponse<typeof doc>>(
		{ success: true, code: 201, message: "Telemetry recorded", data: doc },
		{ status: 201 },
	);
});
