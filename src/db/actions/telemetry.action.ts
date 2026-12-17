import { Telemetry } from "@/db/mongo-schema";

export interface TelemetryInput {
	source: string;
	event: string;
	payload: unknown;
	timestamp?: Date | string;
}

export const insertTelemetry = async (data: TelemetryInput) => {
	const doc = await Telemetry.create({
		source: data.source,
		event: data.event,
		payload: data.payload,
		timestamp: data.timestamp ? new Date(data.timestamp) : new Date(),
	});
	return doc.toJSON();
};

export const insertTelemetryBulk = async (records: TelemetryInput[]) => {
	const docs = records.map((r) => ({
		source: r.source,
		event: r.event,
		payload: r.payload,
		timestamp: r.timestamp ? new Date(r.timestamp) : new Date(),
	}));
	const result = await Telemetry.insertMany(docs, { ordered: false });
	return { inserted: result.length };
};
