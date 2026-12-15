import { mock } from "bun:test";

// Middleware tests exercise the missing-account path without opening a database connection.
mock.module("@/db", () => ({
	prisma: { client: { findFirst: async () => null } },
	isMongoConnected: () => false,
	getMongoConnectionState: () => "disconnected",
	isPrismaConnected: () => false,
	waitForDatabases: async () => ({ prisma: false, mongodb: false }),
}));

export const { hospitalityRouter } = await import("@/modules/hospitality");
