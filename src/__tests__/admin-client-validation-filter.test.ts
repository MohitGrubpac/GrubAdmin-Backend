import { expect, mock, test } from "bun:test";
import { Hono } from "hono";
import type { Prisma } from "@/db/types";

const findMany = mock(async (_args: Prisma.clientFindManyArgs) => []);
const count = mock(async (_args: Prisma.clientCountArgs) => 0);
mock.module("@/db", () => ({ prisma: { client: { findMany, count } } }));
mock.module("@/utils/account", () => ({ checkEmailAvailability: mock() }));
mock.module("@/utils/vertical-email-registry", () => ({
	claimVerticalEmail: mock(), releaseVerticalEmailByOwner: mock(), syncVerticalEmailRegistry: mock(),
}));

const { getClients } = await import("@/db/actions/client.actions");
const { createClientRequestBodyValidator, updateClientRequestBodyValidator } =
	await import("@/modules/admin/validators/client.validators");

const app = new Hono();
app.onError((e, c) => c.text(e.message, 400));
app.post("/", createClientRequestBodyValidator, (c) => c.json(c.req.valid("json")));
app.put("/", updateClientRequestBodyValidator, (c) => c.json(c.req.valid("json")));

function validate(method: string, name?: string) {
	return app.request("/", {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			name, client_id: "CLI001", email: "client@example.invalid",
			country_code: "+91", mobile_number: "0000000000", country: "India",
			state: "Delhi", vertical_id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
		}),
	});
}

for (const method of ["POST", "PUT"]) {
	test(method + " rejects numbers, symbols and empty names", async () => {
		for (const name of ["Rahul123@#", "Rahul123", "Rahul@", "---", " ", "A\nB"]) {
			expect((await validate(method, name)).status).toBe(400);
		}
	});
	test(method + " trims names and supports initials and multiple scripts", async () => {
		for (const name of ["Rahul Kumar", "A. D’Souza", "Anne-Marie O'Neil", "हिमांशु पाटील", "José"]) {
			const res = await validate(method, "  " + name + "  ");
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({ name });
		}
	});
}
test("name is mandatory only on create", async () => {
	expect((await validate("POST")).status).toBe(400);
	expect((await validate("PUT")).status).toBe(200);
});

for (const fetch_all of [false, true]) {
	test((fetch_all ? "export" : "list") + " combines vertical and case-insensitive name filters", async () => {
		await getClients({ filter: ["delivery", "medical", "hospitality", "camping"], query: "rAhUl", fetch_all });
		const where = findMany.mock.calls.at(-1)?.[0].where;
		expect(where?.vertical).toEqual({ name: { in: ["Delivery", "Medical", "Hospitality", "Camping"] } });
		expect(where?.OR).toContainEqual({ name: { contains: "rAhUl", mode: "insensitive" } });
		expect(count.mock.calls.at(-1)?.[0].where).toEqual(where);
	});
}

test("unfiltered, restricted and empty permission scopes remain distinct", async () => {
	await getClients({});
	expect(findMany.mock.calls.at(-1)?.[0].where?.vertical).toBeUndefined();
	await getClients({ filter: [] });
	expect(findMany.mock.calls.at(-1)?.[0].where?.vertical).toEqual({ name: { in: [] } });
	await getClients({ filter: ["delivery"] });
	expect(findMany.mock.calls.at(-1)?.[0].where?.vertical).toEqual({ name: { in: ["Delivery"] } });
});


mock.module("@/middlewares/auth", () => ({
	authGuard: () => async (c: any, next: () => Promise<void>) => {
		c.set("admin", { role: { permissions_json: {
			verticals: ["delivery", "medical"],
			clients: ["view clients list", "export clients list"],
		} } });
		await next();
	},
}));
mock.module("@/middlewares/common/ip.ts", () => ({ ipMiddleware: (_c: any, next: () => Promise<void>) => next() }));
mock.module("@/services", () => ({ services: { adminLogger: { log: mock() } } }));
const { getClientsHandler } = await import("@/modules/admin/handlers/client/get-clients.handler");
const { exportClientHandler } = await import("@/modules/admin/handlers/client/export-client.handler");
const routes = new Hono();
routes.onError((e, c) => c.json({ message: e.message }, (e as any).code || 500));
routes.get("/list", ...getClientsHandler);
routes.get("/export", ...exportClientHandler);

for (const path of ["/list", "/export"]) {
	test(path + " keeps granted verticals, applies a selection and rejects ungranted filters", async () => {
		const all = await routes.request(path);
		expect(all.status).toBe(200);
		expect(findMany.mock.calls.at(-1)?.[0].where?.vertical).toEqual({ name: { in: ["Delivery", "Medical"] } });
		const selected = await routes.request(path + "?filter=medical&query=RAHUL");
		expect(selected.status).toBe(200);
		expect(selected.headers.get("content-type")).toContain(path === "/export" ? "text/csv" : "application/json");
		expect(findMany.mock.calls.at(-1)?.[0].where?.vertical).toEqual({ name: { in: ["Medical"] } });
		expect(findMany.mock.calls.at(-1)?.[0].where?.OR).toContainEqual({ name: { contains: "RAHUL", mode: "insensitive" } });
		const before = findMany.mock.calls.length;
		expect((await routes.request(path + "?filter=camping")).status).toBe(403);
		expect(findMany.mock.calls.length).toBe(before);
	});
}
