import { createHandlers } from "@/utils/hono-factory";
import { getForgetPasswordOtpByLinkId } from "@/db/actions/otp.actions";
import { APIError } from "@/types/error";
import type { APIResponse } from "@/types/api";

export const validateResetLinkHandler = createHandlers(async (context) => {
	const link_id = context.req.query("link_id");
	const email = context.req.query("email");

	if (!link_id || !email) {
		throw new APIError("link_id and email are required.", undefined, undefined, 400);
	}

	const otpRecord = await getForgetPasswordOtpByLinkId(link_id);

	if (!otpRecord || otpRecord.email !== email.trim().toLowerCase()) {
		throw new APIError(
			"This password reset link has expired or is invalid. Please request a new one.",
			undefined,
			undefined,
			410,
		);
	}

	return context.json<APIResponse<{ valid: boolean }>>({
		success: true,
		code: 200,
		data: { valid: true },
	});
});
