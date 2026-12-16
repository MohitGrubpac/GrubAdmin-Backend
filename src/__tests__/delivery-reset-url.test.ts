import { expect, mock, test } from "bun:test";
import { Hono } from "hono";

const email = "driver+reset@example.com";
const saveOtp = mock(async (_record: { otp: string }) => ({ otp_id: "123456" }));
const sendEmail = mock(async (_message: { text: string }) => {});
mock.module("@/services", () => ({ services: { mailer: { sendEmail } } }));
mock.module("@/utils/message.ts", () => ({ resolveMessageTemplate: () => ({ code: 200 }) }));
mock.module("@/db/actions/vertical-delivery-employee.actions", () => ({
	resolveVerticalDeliveryEmployeeForEmailAuth: async () => ({
		ok: true, employee: { type: "admin", employee: { email, status: "active" } },
	}),
}));
mock.module("@/db/actions/otp.actions.ts", () => ({
	saveOtp, getSavedOtp: async () => ({ otp_id: "123456", createdAt: new Date(0) }),
}));
mock.module("@/db/actions/delivery-employee-otp.actions.ts", () => ({
	getSavedDeliveryEmployeeOtp: async () => null, saveDeliveryEmployeeOtp: mock(),
}));

const { sendForgetPasswordMagicLinkHandler } = await import("@/modules/delivery/handlers/auth/send-forget-password-magic-link.handler");
const { resendOtpHandler } = await import("@/modules/delivery/handlers/auth/resend-otp.handler");
const app = new Hono().post("/send", ...sendForgetPasswordMagicLinkHandler).post("/resend", ...resendOtpHandler);
app.onError((error, c) => c.json({}, "code" in error && error.code === 503 ? 503 : 500));

function request(path: string, origin?: string) {
	mock.module("@/configs/env.ts", () => ({
		DELIVERY_FRONTEND_URL: origin, ADMIN_FRONTEND_URL: "https://other.example.org", FRONTEND_URL: "https://admin.example.com",
	}));
	return app.request(path, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email, otp_id: "123456" }),
	});
}

for (const path of ["/send", "/resend"]) {
	test(path + " uses the configured Delivery portal and preserves link parameters", async () => {
		for (const env of ["staging", "preprod", "v1"]) {
			const origin = "https://fleet-" + env + ".example.org";
			expect((await request(path, origin + "/")).status).toBe(200);
			const link = new URL(sendEmail.mock.calls.at(-1)![0].text.split("\n")[1]!);
			expect(link.origin).toBe(origin);
			expect(link.pathname).toBe("/reset-password");
			expect(link.searchParams.get("token")).toBe(saveOtp.mock.calls.at(-1)![0].otp);
			expect(link.searchParams.get("email")).toBe(email);
			expect(link.searchParams.get("link_id")).toBe("123456");
		}
	});

	test(path + " rejects missing or incorrect configuration before saving or sending", async () => {
		const saved = saveOtp.mock.calls.length;
		const sent = sendEmail.mock.calls.length;
		for (const origin of [undefined, "http://invalid.example", "invalid", "https://example.com/login"]) {
			expect((await request(path, origin)).status).toBe(503);
		}
		expect(saveOtp.mock.calls.length).toBe(saved);
		expect(sendEmail.mock.calls.length).toBe(sent);
	});
}
