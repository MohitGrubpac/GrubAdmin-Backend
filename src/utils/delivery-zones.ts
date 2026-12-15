type ZonePatch = {
	is_dual_zone?: boolean;
	zone_1_status?: boolean;
	zone_2_status?: boolean;
};

type ZoneTelemetry = {
	dual_zone_status?: string | null;
	zone1_status?: string | null;
	zone2_status?: string | null;
};

export const hasZonePatch = (patch: ZonePatch) =>
	patch.is_dual_zone !== undefined || patch.zone_1_status !== undefined || patch.zone_2_status !== undefined;

export function deliveryZoneUpdate(patch: ZonePatch, current?: ZoneTelemetry | null) {
	if (!hasZonePatch(patch)) return {};

	// A mode command sets both switches. Explicit zone values take priority in a full snapshot.
	const mode = patch.is_dual_zone;
	const zone1 = patch.zone_1_status ?? (mode === undefined ? undefined : true);
	const zone2 = patch.zone_2_status ?? mode;
	const state = (on: boolean) => on ? "on" as const : "off" as const;
	const bothOn = (zone1 ?? (current?.zone1_status === "on")) &&
		(zone2 ?? (current?.zone2_status === "on"));

	return {
		...(zone1 !== undefined && { zone1_status: state(zone1) }),
		...(zone2 !== undefined && { zone2_status: state(zone2) }),
		dual_zone_status: state(bothOn),
	};
}
