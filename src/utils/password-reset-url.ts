import { ADMIN_FRONTEND_URL, DELIVERY_FRONTEND_URL } from "@/configs/env.ts";
import { APIError } from "@/types/error";

// Only trust the configured portal origin, never the incoming request host.
export function passwordResetUrl(portal: "admin" | "delivery"): URL {
	const configured = portal === "admin" ? ADMIN_FRONTEND_URL : DELIVERY_FRONTEND_URL;
	const origin = configured?.trim();
	if (origin && /^https:\/\/[^/?#@\\\s]+\/?$/i.test(origin) && URL.canParse(origin)) {
		return new URL("/reset-password", origin);
	}
	throw new APIError("Password reset is temporarily unavailable.", undefined, undefined, 503);
}
