import { Hono } from "hono";
import { ingestTelemetryHandler } from "./handlers/ingest.handler";
import { ingestTelemetryBulkHandler } from "./handlers/ingest-bulk.handler";

export const telemetryRouter = new Hono();

telemetryRouter.post("/", ...ingestTelemetryHandler);
telemetryRouter.post("/bulk", ...ingestTelemetryBulkHandler);
