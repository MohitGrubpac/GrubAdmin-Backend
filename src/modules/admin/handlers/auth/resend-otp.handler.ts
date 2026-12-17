import { createHandlers } from "@/utils/hono-factory";
import { resendOtpRequestBodyValidator } from "../../validators/auth.validators";
import { getUniqueAdmin } from "@/db/actions/admin.actions";
import { APIError } from "@/types/error";
import { Otp } from "@/utils/otp";
import { getSavedOtp, saveOtp } from "@/db/actions/otp.actions";
import { services } from "@/services";
import { MAIL } from "@/configs/env";
import type { APIResponse } from "@/types/api";

const OTP_TTL_SECONDS = 300; // must match otp.model.ts expires value
const RESEND_COOLDOWN_SECONDS = 60;

export const resendOtpHandler = createHandlers(
	resendOtpRequestBodyValidator,
	async (context) => {
		const { email } = context.req.valid("json");
		const normalizedEmail = email.trim().toLowerCase();

		const admin = await getUniqueAdmin({ email: normalizedEmail });

		// Generic response — do not reveal account existence or suspension
		if (!admin || admin.user.status === "suspended") {
			return context.json<APIResponse<{ expires_in: number }>>({
				success: true,
				code: 200,
				data: { expires_in: OTP_TTL_SECONDS },
			});
		}

		const sentOtp = await getSavedOtp(normalizedEmail);

		// Rate limit: enforce cooldown between resends to prevent spam
		if (sentOtp) {
			const secondsSinceLastSend =
				(Date.now() - new Date(sentOtp.updatedAt as any).getTime()) / 1000;

			if (secondsSinceLastSend < RESEND_COOLDOWN_SECONDS) {
				const waitSeconds = Math.ceil(RESEND_COOLDOWN_SECONDS - secondsSinceLastSend);
				throw new APIError(
					`Please wait ${waitSeconds} second(s) before requesting another OTP.`,
					undefined,
					undefined,
					429,
				);
			}
		}

		const otp = Otp.generateOtp(4);

		// If existing OTP doc found, update it in-place (resets TTL via createdAt).
		// If expired/missing, create a fresh doc.
		await saveOtp({
			email: normalizedEmail,
			otp,
			role: admin.type ?? "admin",
			for_what: sentOtp?.for_what ?? "login",
			...(sentOtp?.otp_id ? { otp_id: sentOtp.otp_id } : {}),
		});

		await services.mailer.sendEmail({
			from: MAIL,
			subject: "OTP",
			to: normalizedEmail,
			text: `Your new OTP is ${otp}. It expires in ${OTP_TTL_SECONDS / 60} minutes.`,
		});

		return context.json<APIResponse<{ expires_in: number }>>({
			success: true,
			code: 200,
			data: { expires_in: OTP_TTL_SECONDS },
		});
	},
);
