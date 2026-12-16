import { DELIVERY_FRONTEND_URL } from "@/configs/env.ts";
import { APIError } from "@/types/error";

const deliveryOrigins = new Set([
	"https://delivery-staging.grubpacuat.com",
	"https://delivery-preprod.grubpacuat.com",
	"https://delivery-v1.grubpacuat.com",
]);

export function deliveryResetUrl(email: string, token: string): URL {
	const origin = DELIVERY_FRONTEND_URL?.trim().replace(/\/$/, "");
	if (!origin || !deliveryOrigins.has(origin)) {
		throw new APIError("Delivery password reset is unavailable. Check DELIVERY_FRONTEND_URL.", undefined, undefined, 503);
	}
	const url = new URL("/reset-password", origin);
	url.searchParams.set("token", token);
	url.searchParams.set("email", email);
	return url;
}
