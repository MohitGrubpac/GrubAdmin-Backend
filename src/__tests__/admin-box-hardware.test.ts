import { expect, mock, test } from "bun:test";
import { Hono } from "hono";

const fields = [
	"power_status", "ioniser_status", "adas_status", "bluetooth_status", "camera_status",
	"gps_status", "gyrosensor_status", "port_big_status", "port_small_status",
	"save_to_memory_status", "sim_status", "solar_status", "turn_signal_status",
	"wifi_status", "advert_screen_status", "light_status", "dual_zone_status",
	"charging_status", "zone1_status", "zone2_status",
];

const create = mock(async ({ data }: any) => ({ id: "box", ...data, telemetry: data.telemetry.create }));
mock.module("@/db", () => ({
	prisma: { box: { create }, box_lock: { create: mock() } },
	isMongoConnected: () => true, getMongoConnectionState: () => "connected",
}));
mock.module("@/db/mongo-schema", () => ({ BoxConfig: { create: mock() } }));
mock.module("@/db/actions/client.actions.ts", () => ({ getUniqueClient: mock() }));
mock.module("@/db/actions/vertical.actions.ts", () => ({ getVertical: async () => ({ name: "Delivery" }) }));
mock.module("@/services/system-log.ts", () => ({ loggerService: {} }));
mock.module("@/services", () => ({
	services: { adminLogger: { log: mock() }, adminNotifications: { notifyCreation: mock() } },
}));
mock.module("@/utils/permission.ts", () => ({ Permission: { checkAdminPermissions: mock() } }));
mock.module("@/middlewares/auth", () => ({ authGuard: () => async (_: unknown, next: () => Promise<void>) => next() }));
mock.module("@/middlewares/common/ip.ts", () => ({ ipMiddleware: async (_: unknown, next: () => Promise<void>) => next() }));

const { createBoxHandler } = await import("@/modules/admin/handlers/box/create-box.handler");
const app = new Hono().post("/admin/box", ...createBoxHandler);
app.onError((err, c) => c.json({ error: err.message }, (err as any).code === 400 ? 400 : 500));
const request = (values: Record<string, unknown>) => app.request("/admin/box", {
	method: "POST", headers: { "Content-Type": "application/json" },
	body: JSON.stringify({ box_id: "box", vertical: "01KBQDHRG48S8MTJ3JWS1E00PD", ...values }),
});

test("creation defaults all hardware to off independently of inventory and readings", async () => {
	for (const value of [undefined, null, "unknown", "off"]) {
		const res = await request({
			...Object.fromEntries(fields.map(field => [field, value])),
			battery_percentage: 0, health_status: "healthy",
		});
		expect(res.status).toBe(200);
		const data = create.mock.calls.at(-1)![0].data;
		expect(data.status).toBe("active");
		expect(data.telemetry.create).toMatchObject({ battery_percentage: 0, health_status: "healthy" });
		for (const field of fields) expect(data.telemetry.create[field]).toBe("off");
	}
});

test("creation preserves each explicitly enabled component independently", async () => {
	for (const enabled of fields) {
		const res = await request({ [enabled]: " ON " });
		expect(res.status).toBe(200);
		const telemetry = create.mock.calls.at(-1)![0].data.telemetry.create;
		for (const field of fields) expect(telemetry[field]).toBe(field === enabled ? "on" : "off");
	}
});

test("invalid hardware states fail before writing", async () => {
	const before = create.mock.calls.length;
	expect((await request({ light_status: "invalid" })).status).toBe(400);
	expect(create.mock.calls.length).toBe(before);
});
