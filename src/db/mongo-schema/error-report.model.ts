import { type Document, model, Schema } from "mongoose";

export interface ErrorReportModel extends Document {
	fingerprint: string;
	name: string;
	message: string;
	stack?: string;
	source: "http" | "uncaught" | "unhandled_rejection" | "bun_server";
	env: string;
	count: number;
	first_seen: Date;
	last_seen: Date;
	context_latest: Record<string, unknown>;
	createdAt: Date;
	updatedAt: Date;
}

const errorReportSchema = new Schema<ErrorReportModel>(
	{
		fingerprint: { type: String, required: true, unique: true, index: true },
		name: { type: String, required: true, trim: true },
		message: { type: String, required: true, trim: true },
		stack: { type: String },
		source: {
			type: String,
			enum: ["http", "uncaught", "unhandled_rejection", "bun_server"],
			required: true,
		},
		env: { type: String, required: true, trim: true },
		count: { type: Number, default: 1 },
		first_seen: { type: Date, default: () => new Date() },
		last_seen: { type: Date, default: () => new Date(), index: true },
		context_latest: { type: Schema.Types.Mixed, default: {} },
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

errorReportSchema.index({ last_seen: -1 });
errorReportSchema.index({ source: 1, env: 1 });

export const ErrorReport = model<ErrorReportModel>(
	"error_report",
	errorReportSchema,
	"error_reports",
);
