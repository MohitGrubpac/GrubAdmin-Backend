import { describe, expect, test, mock, beforeEach } from "bun:test";
import { Hono } from "hono";
import { updateBoxSettingsBodyValidator } from "@/modules/delivery-mobile/validators/box.validators";
import { APIError } from "@/types/error";

const mockPrisma = {
	vertical_delivery_employee_box: {
		findFirst: mock(() => Promise.resolve(null)),
		findMany: mock(() => Promise.resolve([])),
		findUnique: mock(() => Promise.resolve(null)),
		updateMany: mock(() => Promise.resolve({ count: 1 })),
		create: mock(() => Promise.resolve({})),
	},
	box: {
		update: mock(async (args: { data: { telemetry: { upsert: { create: object; update: object } } } }) => ({
			id: "box-ulid", box_display_id: "GP-1",
			telemetry: { dual_zone_status: "on", zone1_status: "on", zone2_status: "on", ...args.data.telemetry.upsert.update },
		})),
		findFirst: mock(() => Promise.resolve(null)),
		updateMany: mock(() => Promise.resolve({ count: 1 })),
	},
	box_telemetry_latest: {
		upsert: mock(() => Promise.resolve({})),
	},
	$transaction: mock(async (callback: (tx: typeof mockPrisma) => Promise<unknown>) =>
		callback(mockPrisma),
	),
};

mock.module("@/db", () => ({
	prisma: mockPrisma,
	isMongoConnected: () => true,
	getMongoConnectionState: () => "connected",
}));

const { registerDriverBox, resolveDriverBoxById, updateDriverBoxSettings } = await import(
	"@/db/actions/delivery-mobile/box.actions.ts"
);

describe("delivery-mobile box actions — resolveDriverBoxById", () => {
	beforeEach(() => {
		mockPrisma.vertical_delivery_employee_box.findFirst.mockReset();
	});

	test("returns box when assignment is shared", async () => {
		const box = {
			id: "box-ulid",
			box_display_id: "GP-BOX-556102",
			name: "Box #556102",
			connection_employee_id: null,
			telemetry: null,
			lock: null,
			connection_employee: null,
		};

		mockPrisma.vertical_delivery_employee_box.findFirst.mockResolvedValue({
			id: "assignment-1",
			status: "shared",
			box,
		} as any);

		const result = await resolveDriverBoxById({
			box_id: "box-ulid",
			client_id: "client-1",
			employee_id: "driver-1",
		});

		expect(result.box.id).toBe("box-ulid");
		expect(result.box.box_display_id).toBe("GP-BOX-556102");
		expect(mockPrisma.vertical_delivery_employee_box.findFirst).toHaveBeenCalledTimes(1);
	});

	test("throws 404 when no assignment exists", async () => {
		mockPrisma.vertical_delivery_employee_box.findFirst.mockResolvedValue(null);

		await expect(
			resolveDriverBoxById({
				box_id: "missing-ulid",
				client_id: "client-1",
				employee_id: "driver-1",
			}),
		).rejects.toThrow(APIError);
	});

	test("throws 403 when assignment is blocked", async () => {
		mockPrisma.vertical_delivery_employee_box.findFirst.mockResolvedValue({
			id: "assignment-1",
			status: "blocked",
			box: {
				id: "box-ulid",
				box_display_id: "GP-BOX-556102",
				name: "Box",
				connection_employee_id: null,
				telemetry: null,
				lock: null,
				connection_employee: null,
			},
		} as any);

		try {
			await resolveDriverBoxById({
				box_id: "box-ulid",
				client_id: "client-1",
				employee_id: "driver-1",
			});
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(APIError);
			expect((error as APIError).code).toBe(403);
		}
	});
});

describe("delivery-mobile box actions — registerDriverBox", () => {
	const box = {
		id: "box-ulid",
		box_display_id: "GP-BOX-556102",
		name: "Box #556102",
		status: "active",
		connection_employee_id: null,
		telemetry: null,
		lock: null,
	};

	beforeEach(() => {
		mockPrisma.box.findFirst.mockReset();
		mockPrisma.box.findFirst.mockResolvedValue(box as any);
		mockPrisma.vertical_delivery_employee_box.findFirst.mockReset();
		mockPrisma.vertical_delivery_employee_box.findUnique.mockReset();
		mockPrisma.vertical_delivery_employee_box.updateMany.mockReset();
		mockPrisma.vertical_delivery_employee_box.create.mockReset();
	});

	test("reactivates the same employee's unlinked assignment", async () => {
		mockPrisma.vertical_delivery_employee_box.findFirst.mockResolvedValue({
			id: "assignment-1",
			status: "unlinked",
			unlinked_at: new Date(),
			access: "public",
		} as any);
		mockPrisma.vertical_delivery_employee_box.updateMany.mockResolvedValue({ count: 1 });

		const result = await registerDriverBox({
			scanned_code: " GP-BOX-556102 ",
			employee_id: "driver-1",
			client_id: "client-1",
		});

		expect(result.id).toBe("box-ulid");
		expect(mockPrisma.vertical_delivery_employee_box.updateMany).toHaveBeenCalledWith({
			where: expect.objectContaining({
				id: "assignment-1",
				employee_id: "driver-1",
				box_id: "box-ulid",
				status: "unlinked",
			}),
			data: {
				status: "shared",
				unlinked_at: null,
				access: "direct",
				created_at: expect.any(Date),
			},
		});
		expect(mockPrisma.vertical_delivery_employee_box.create).not.toHaveBeenCalled();
	});

	test("returns the existing conflict when concurrent reactivation already won", async () => {
		mockPrisma.vertical_delivery_employee_box.findFirst.mockResolvedValue({
			id: "assignment-1",
			status: "unlinked",
		} as any);
		mockPrisma.vertical_delivery_employee_box.updateMany.mockResolvedValue({ count: 0 });
		mockPrisma.vertical_delivery_employee_box.findUnique.mockResolvedValue({
			status: "shared",
		} as any);

		await expect(
			registerDriverBox({
				scanned_code: "GP-BOX-556102",
				employee_id: "driver-1",
				client_id: "client-1",
			}),
		).rejects.toMatchObject({ code: 409 });
	});

	test("keeps blocked assignments rejected", async () => {
		mockPrisma.vertical_delivery_employee_box.findFirst.mockResolvedValue({
			id: "assignment-1",
			status: "blocked",
		} as any);

		await expect(
			registerDriverBox({
				scanned_code: "GP-BOX-556102",
				employee_id: "driver-1",
				client_id: "client-1",
			}),
		).rejects.toMatchObject({ code: 403 });
	});
});

describe("delivery-mobile zone settings", () => {
	const app = new Hono()
		.onError((err, c) => c.json({ message: err.message }, err instanceof APIError ? 400 : 500))
		.patch("/", updateBoxSettingsBodyValidator, async (c) => {
			const result = await updateDriverBoxSettings({
				box_id: "box-ulid", client_id: "client-1", employee_id: "driver-1",
				patch: c.req.valid("json"),
			});
			return c.json(result.settings);
		});

	const send = (body: object) => app.request("/", {
		method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
	});

	beforeEach(() => {
		mockPrisma.box.update.mockClear();
		mockPrisma.vertical_delivery_employee_box.findFirst.mockResolvedValue({
			status: "shared", box: { id: "box-ulid", telemetry: { zone1_status: "on", zone2_status: "on" } },
		} as any);
	});

	for (const zone of [1, 2]) {
		for (const enabled of [true, false]) {
			test("zone " + zone + " alone accepts " + enabled, async () => {
				const field = "zone_" + zone + "_status";
				const response = await send({ [field]: enabled });
				expect(response.status).toBe(200);
				const settings = await response.json();
				expect(settings).toMatchObject({ [field]: enabled, is_dual_zone: enabled });
				if (zone === 1) expect(settings).toMatchObject({ zone_2_status: true });
				const data = { ["zone" + zone + "_status"]: enabled ? "on" : "off", dual_zone_status: enabled ? "on" : "off" };
				expect(mockPrisma.box.update.mock.calls[0]![0].data.telemetry.upsert)
					.toEqual({ create: data, update: data });
			});
		}
	}

	for (const mode of [true, false]) {
		test("main switch sets both zone states for mode " + mode, async () => {
			const response = await send({ is_dual_zone: mode });
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				is_dual_zone: mode, zone_1_status: true, zone_2_status: mode,
			});
		});
	}

	test("mixed settings persist both zones and existing fields together", async () => {
		const patch = { zone_1_status: true, zone_2_status: false, is_dual_zone: false, light_enabled: true };
		const response = await send(patch);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject(patch);
		expect(mockPrisma.box.update).toHaveBeenCalledTimes(1);
	});

	test("empty, unknown and non-boolean patches still fail before writing", async () => {
		for (const patch of [{}, { unknown: true }, { zone_1_status: "false" }, { zone_2_status: null }]) {
			expect((await send(patch)).status).toBe(400);
		}
		expect(mockPrisma.box.update).not.toHaveBeenCalled();
	});
});
