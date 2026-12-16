import { beforeEach, expect, mock, test } from "bun:test";

const db: any = {};
mock.module("@/db", () => ({
	prisma: db, isMongoConnected: () => true, getMongoConnectionState: () => "connected",
}));
mock.module("@/db/mongo-schema", () => ({ BoxConfig: { find: async () => [] } }));
mock.module("@/services/system-log.ts", () => ({ loggerService: {} }));
mock.module("@/utils/account", () => ({ assertEmailAvailableInVertical: async () => {} }));
mock.module("@/utils/vertical-email-registry", () => ({ claimVerticalEmail: mock(), releaseVerticalEmailsByOwners: mock(), syncVerticalEmailRegistry: async () => {} }));

mock.module("@/db/actions/client.actions.ts", () => ({ getUniqueClient: mock() }));
const { getVerticalDeliveryEmployees, updateVerticalDeliveryEmployeeById } =
	await import("@/db/actions/vertical-delivery-employee.actions");
const { getDeliveryGrubpacList } = await import("@/db/actions/box.actions");
const { BoxLifecycleService } = await import("@/services/resource-lifecycle/box-lifecycle.service");
const { RestaurantLifecycleService } = await import("@/services/resource-lifecycle/restaurant-lifecycle.service");

const client_id = "owner";
const employee = { id: "driver", client_id };
beforeEach(() => {
	db.$transaction = (fn: Function | Promise<unknown>[]) => Array.isArray(fn) ? Promise.all(fn) : fn(db);
	db.client = { findUnique: async () => ({ vertical_id: "delivery" }) };
	db.restaurant = { findUnique: async () => ({ id: "A", client_id }) };
	db.vertical_delivery_employee = {
		findMany: async () => [],
		count: async () => 0,
		findUnique: async () => ({ ...employee, restaurant_id: "A" }),
		updateMany: async () => ({ count: 0 }),
	};
	db.box = {};
});

test("D01 list omits passwords from both employee representations", async () => {
	db.vertical_delivery_employee.findMany = async ({ omit }: any) => {
		expect(omit).toEqual({ password: true });
		return [{ ...employee, password: "sentinel" }];
	};
	const { employees } = await getVerticalDeliveryEmployees({ client_id });
	expect(JSON.stringify(employees)).not.toContain('"password"');
});

test("D12 manager expansion applies to browsing only, for rows and counts", async () => {
	for (const query of ["driver", "missing", undefined]) {
		const check = ({ where }: any) => {
			expect(where.client_id).toBe(client_id);
			expect(where.OR.some((item: any) => item.role === "manager")).toBe(!query);
			if (query) expect(where.OR[0].first_name.contains).toBe(query);
		};
		db.vertical_delivery_employee.findMany = async (args: any) => { check(args); return []; };
		db.vertical_delivery_employee.count = async (args: any) => { check(args); return 0; };
		await getVerticalDeliveryEmployees({ client_id, query, include_all_managers: true });
	}
});

test("D03 stale profile saves cannot undo assignment or unassign", async () => {
	for (const restaurant_id of ["B", null]) {
		await expect(updateVerticalDeliveryEmployeeById({
			...employee, last_name: "New", restaurant_id,
		})).rejects.toMatchObject({ code: 409 });
	}
});

test("D03 unchanged and omitted assignments still allow profile edits", async () => {
	db.vertical_delivery_employee.update = async ({ data }: any) => data;
	for (const restaurant_id of ["A", undefined]) {
		const result = await updateVerticalDeliveryEmployeeById({ ...employee, last_name: "New", restaurant_id });
		expect(result.last_name).toBe("New");
	}
	db.vertical_delivery_employee.findUnique = async () => ({ ...employee, restaurant_id: null });
	const assigned = await updateVerticalDeliveryEmployeeById({
		...employee, restaurant_id: "A", expected_restaurant_id: null,
	});
	expect(assigned.restaurant_id).toBe("A");
});

test("D03 guard both profile and email writes, including concurrent changes", async () => {
	for (const email of [undefined, "driver@example.com"]) {
		db.vertical_delivery_employee.update = async ({ where, data }: any) => {
			expect(where).toEqual({ ...employee, restaurant_id: "A" });
			return data;
		};
		const args = { ...employee, email, restaurant_id: "B", expected_restaurant_id: "A" };
		expect((await updateVerticalDeliveryEmployeeById(args)).restaurant_id).toBe("B");
		db.vertical_delivery_employee.update = async () => {
			throw Object.assign(new Error("Record changed"), { code: "P2025" });
		};
		await expect(updateVerticalDeliveryEmployeeById(args)).rejects.toMatchObject({ code: 409 });
	}
});

test("D02 suspend only currently shared boxes", async () => {
	db.restaurant_box = { findMany: async ({ where }: any) => {
		expect(where).toEqual({ restaurant_id: { in: ["A"] }, status: "shared" });
		return [{ box_id: "current" }];
	} };
	db.box.findMany = async () => [{ id: "current", status: "active" }];
	db.box.updateMany = mock(async () => ({ count: 1 }));
	await new BoxLifecycleService().suspendResources({
		restaurant_ids: ["A"], client_id, action: "suspend", destination_restaurant_id: null,
	}, db);
	expect(db.box.updateMany).toHaveBeenCalledWith({
		where: { id: { in: ["current"] } }, data: { status: "suspended" },
	});
});

test("D07 inactive links allow deletion while an active box still blocks it", async () => {
	const service = new RestaurantLifecycleService();
	db.restaurant_deleted = { createMany: async () => ({ count: 1 }) };
	db.restaurant.deleteMany = mock(async () => ({ count: 1 }));
	db.box.findMany = async () => [{ id: "box" }];
	for (const status of ["shared", "not_shared"]) {
		db.restaurant.findMany = async ({ include }: any) => [{
			id: "A", client_id, client: {},
			restaurant_boxes: include.restaurant_boxes.where?.status === status ? [{ box_id: "box" }] : [],
		}];
		const result = service.deleteWithResources(["A"], client_id, null);
		if (status === "shared") await expect(result).rejects.toMatchObject({ code: 409 });
		else expect((await result).affected_box_ids).toEqual([]);
	}
	expect(db.restaurant.deleteMany).toHaveBeenCalledTimes(1);
});

test("D09 power groups preserve explicit filters and exclude incompatible selections", async () => {
	db.box.count = async ({ where }: any) => where.telemetry?.is.power_status === "on" ? 51 : 1;
	for (const power_status of ["unknown", "off", "on", undefined]) {
		const seen: (string | undefined)[] = [];
		db.box.findMany = async ({ where }: any) => { seen.push(where.telemetry?.is.power_status); return []; };
		const args = { client_id, group_by: "power_status" as const, power_status };
		const result = await getDeliveryGrubpacList(args);
		expect(seen).toEqual(power_status ? [power_status] : ["on", undefined]);
		expect(result.total_count).toBe(!power_status ? 52 : power_status === "on" ? 51 : 1);
		if (power_status) {
			const opposite = power_status === "on" ? "off" : "on";
			const empty = await getDeliveryGrubpacList({ ...args, group_by_selected_table: opposite });
			expect(empty.groups?.[opposite]?.count).toBe(0);
		}
	}
});
