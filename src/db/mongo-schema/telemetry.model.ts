import { type Document, model, Schema } from "mongoose";

export interface TelemetryModel extends Document {
	source: string;
	event: string;
	payload: unknown;
	timestamp: Date;
	createdAt: Date;
	updatedAt: Date;
}

const telemetrySchema = new Schema<TelemetryModel>(
	{
		source: {
			type: String,
			required: true,
			trim: true,
			index: true,
		},
		event: {
			type: String,
			required: true,
			trim: true,
			index: true,
		},
		payload: {
			type: Schema.Types.Mixed,
			required: true,
		},
		timestamp: {
			type: Date,
			default: () => new Date(),
			index: true,
		},
	},
	{
		timestamps: true,
		toJSON: {
			transform: (_, doc) => {
				doc["id"] = doc["_id"];
				// @ts-ignore
				delete doc["_id"];
				// @ts-ignore
				delete doc["__v"];
			},
		},
	},
);

telemetrySchema.index({ source: 1, event: 1 });
telemetrySchema.index({ timestamp: -1 });

export const Telemetry = model<TelemetryModel>("telemetry", telemetrySchema, "telemetry");
