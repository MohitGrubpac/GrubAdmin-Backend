import { beforeEach, expect, mock, test } from "bun:test";
import { Hono } from "hono";

let vertical = "Delivery";
let telemetry: Record<string, string> = {};
const write = (data: Record<string, string>) => (telemetry = { ...telemetry, ...data });

mock.module("@/db", () => ({
	prisma: {
		box: { findUnique: async () => ({
			id: "box", client_id: "client", vertical_id: "vertical", vertical: { name: vertical }, telemetry,
		}) },
		box_telemetry_latest: {
			upsert: async ({ update }: { update: Record<string, string> }) => write(update),
		},
	},
}));
mock.module("@/db/actions/simulator.connection.actions.ts", () => ({
	enforceSimulatorHeartbeatTimeout: async () => {},
	recordSimulatorHeartbeat: () => {},
	disconnectSimulatorBoxOnPowerOff: async () => {},
	connectSimulatorBox: async () => {},
	resetSimulatorBoxConnection: async () => {},
	buildSimulatorConnectedUser: () => null,
	isSimulatorDriverConnected: () => false,
	resolveSimulatorActiveConnectionEmployeeId: () => null,
	simulatorBoxConnectionInclude: {},
}));
mock.module("@/db/actions/simulator.actions.ts", () => ({
	updateBoxTelemetry: async (_id: string, data: Record<string, string>) => write(data),
	evaluateSimulatorTelemetryNotifications: () => [],
	createSimulatorNotifications: async () => {},
}));

const { updateStateHandler } = await import("@/modules/simulator/handlers/update-state.handler");
const { updateSettingsHandler } = await import("@/modules/simulator/handlers/driver-controls.handler");
const app = new Hono()
	.patch("/:box_id/state", ...updateStateHandler)
	.patch("/:box_id/settings", ...updateSettingsHandler);
const patch = (route: string, data: object) => app.request("/box/" + route, {
	method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
});

beforeEach(() => {
	vertical = "Delivery";
	telemetry = {};
});

test("Delivery simulator keeps both screens in sync across settings and state writes", async () => {
	expect((await patch("settings", { is_dual_zone: true })).status).toBe(200);
	expect(telemetry).toMatchObject({ zone1_status: "on", zone2_status: "on", dual_zone_status: "on" });
	for (const enabled of [false, true]) {
		const res = await patch("state", { zone_2_status: enabled });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			data: { is_dual_zone: enabled, settings: {
				zone_1_status: true, zone_2_status: enabled, is_dual_zone: enabled,
			} },
		});
	}
});

test("explicit zone values override stale mode in a Delivery snapshot", async () => {
	await patch("state", { is_dual_zone: true, zone_1_status: true, zone_2_status: false });
	expect(telemetry.dual_zone_status).toBe("off");
});

test("other verticals retain independent telemetry flags", async () => {
	vertical = "Medical";
	await patch("state", { is_dual_zone: true, zone_2_status: false });
	expect(telemetry).toMatchObject({ dual_zone_status: "on", zone2_status: "off" });
});
