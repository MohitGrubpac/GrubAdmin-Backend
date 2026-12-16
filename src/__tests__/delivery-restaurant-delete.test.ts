import { beforeEach, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { APIError } from "@/types/error";

const source = "01KBQDHRG48S8MTJ3JWS1E00PD";
const second = "01KBQDHRG48S8MTJ3JWS1E00PE";
const dest = "01KBQDHRG48S8MTJ3JWS1E00PF";
const client_id = "owner";
const boxes = Array.from({ length: 10 }, (_, i) => "box" + i);
const db: any = {};
const config = mock(async () => {});
mock.module("@/db", () => ({ prisma: db, isMongoConnected: () => true, getMongoConnectionState: () => "connected" }));
mock.module("@/db/mongo-schema", () => ({ BoxConfig: { updateMany: config } }));
mock.module("@/services/system-log.ts", () => ({ loggerService: { log: mock() } }));
mock.module("@/middlewares/auth", () => ({
	deliveryAuthGuard: () => async (c: any, next: () => Promise<void>) => {
		c.set("client_id", client_id);
		c.set("type", "admin");
		c.set("user", { name: "Owner" });
		await next();
	},
}));

const { deleteRestaurantsHandler } = await import("@/modules/delivery/handlers/restaurant/delete-restaurants.handler");
const app = new Hono().delete("/restaurant", ...deleteRestaurantsHandler);
app.onError((err, c) => {
	if (!(err instanceof APIError)) throw err;
	return c.json(err.data ?? {}, err.code as 400 | 404 | 409);
});
const remove = (fields: object) => app.request("/restaurant", {
	method: "DELETE", headers: { "Content-Type": "application/json" },
	body: JSON.stringify({ ids: [source], ...fields }),
});

let active: string[], employees: number;
beforeEach(() => {
	active = boxes;
	employees = 2;
	config.mockClear();
	db.$transaction = (fn: (tx: unknown) => unknown) => fn(db);
	db.restaurant = {
		findUnique: async ({ where }: any) => ({ id: where.id, status: "active" }),
		findMany: async ({ where }: any) => where.id.in.map((id: string) => ({
			id, client_id, name: id,
			restaurant_boxes: id === source ? active.map(box_id => ({ box_id })) : [],
		})),
		deleteMany: mock(async () => ({})),
	};
	db.restaurant_deleted = { createMany: mock(async () => ({})) };
	db.restaurant_box = { deleteMany: mock(async () => ({})) };
	db.vertical_delivery_employee_box = { deleteMany: mock(async () => ({})) };
	db.vertical_delivery_employee = {
		count: async () => employees, findMany: async () => [],
		updateMany: mock(async () => ({ count: employees })),
	};
	db.box = {
		findMany: async ({ where }: any) => where.status === "suspended" ? [] : active.map(id => ({ id })),
	};
});

test("explicit unassign releases 10 boxes and 2 employees before deleting", async () => {
	const res = await remove({ resource_status: "unassign", destination_restaurant_id: null });
	expect(res.status).toBe(200);
	expect(await res.json()).toMatchObject({ data: { affected_box_ids: boxes, affected_employee_count: 2 } });
	expect(db.restaurant_box.deleteMany).toHaveBeenCalledWith({ where: { restaurant_id: { in: [source] } } });
	expect(db.vertical_delivery_employee_box.deleteMany).toHaveBeenCalledWith({ where: { box_id: { in: boxes } } });
	expect(config).toHaveBeenCalledWith({ box_id: { $in: boxes } }, { $set: { driver_id: null, restaurant_id: null } });
	const scope = { client_id, restaurant_id: { in: [source] } };
	expect(db.vertical_delivery_employee.updateMany).toHaveBeenCalledWith({
		where: { ...scope, status: { not: "suspended" } }, data: { restaurant_id: null, status: "unassigned" },
	});
	expect(db.vertical_delivery_employee.updateMany).toHaveBeenCalledWith({
		where: { ...scope, status: "suspended" }, data: { restaurant_id: null },
	});
	expect(db.restaurant.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [source] }, client_id } });
});

test("plain deletes protect active boxes and employees independently", async () => {
	for (const [ids, count] of [[boxes, 2], [boxes, 0], [[], 2]] as [string[], number][]) {
		active = ids;
		employees = count;
		const res = await remove({ destination_restaurant_id: null });
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ box_count: ids.length, employee_count: count });
	}
	expect(db.restaurant_deleted.createMany).not.toHaveBeenCalled();
});

test("reject contradictory, invalid and self-reassignment requests before writes", async () => {
	for (const args of [
		{ resource_status: "unassign", destination_restaurant_id: dest },
		{ resource_status: "assign" }, { resource_status: "invalid" },
		{ destination_restaurant_id: source },
	]) expect((await remove(args)).status).toBe(400);
	expect(db.restaurant_deleted.createMany).not.toHaveBeenCalled();
});

test("bulk unassign accepts omitted destination and scopes deletion to the owner", async () => {
	active = [];
	expect((await remove({ ids: [source, second], resource_status: "unassign" })).status).toBe(200);
	expect(db.restaurant.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [source, second] }, client_id } });
	expect(config).not.toHaveBeenCalled();
});

test("empty restaurant remains deletable without an action", async () => {
	active = [];
	employees = 0;
	expect((await remove({})).status).toBe(200);
});

test("missing or foreign restaurant cannot be deleted", async () => {
	db.restaurant.findMany = async () => [];
	expect((await remove({ resource_status: "unassign" })).status).toBe(404);
	expect(db.restaurant_deleted.createMany).not.toHaveBeenCalled();
});

test("legacy destination and explicit assign both move resources instead of releasing them", async () => {
	db.restaurant_box.findMany = async ({ where }: any) =>
		where.restaurant_id === dest ? [] : boxes.map(box_id => ({ box_id }));
	db.restaurant_box.createMany = mock(async () => ({}));
	db.box.findMany = async ({ where }: any) => where.status.not === "active" ? [] : boxes.map(id => ({ id }));
	db.vertical_delivery_employee.findMany = async ({ where }: any) =>
		where.role ? [] : [{ id: "driver", role: "delivery", restaurant_id: source }];
	for (const resource_status of [undefined, "assign"]) {
		expect((await remove({ resource_status, destination_restaurant_id: dest })).status).toBe(200);
	}
	expect(db.restaurant_box.createMany).toHaveBeenCalledTimes(2);
	expect(db.restaurant_box.createMany).toHaveBeenCalledWith({
		data: boxes.map(box_id => ({ box_id, restaurant_id: dest, status: "shared" })),
	});
	expect(db.vertical_delivery_employee.updateMany).toHaveBeenCalledWith({
		where: { id: { in: ["driver"] } }, data: { restaurant_id: dest },
	});
	expect(db.vertical_delivery_employee_box.deleteMany).not.toHaveBeenCalled();
});

test("unknown destination never falls back to unassign", async () => {
	db.restaurant.findUnique = async ({ where }: any) => where.id === dest ? null : { id: source };
	expect((await remove({ destination_restaurant_id: dest })).status).toBe(404);
	expect(db.restaurant_deleted.createMany).not.toHaveBeenCalled();
});
