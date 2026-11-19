import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";

type Sections = Omit<NetworkMap, "version_id">;
type Row<S> = { [K in keyof S]?: S[K] extends (infer V)[] ? V : unknown };

const COLUMNS: { [K in keyof Sections]: string[] } = {
	buses: ["name", "x", "y", "carrier", "v_nom"],
	lines: ["name", "bus0", "bus1", "s_nom", "length"],
	transformers: ["name", "bus0", "bus1", "s_nom"],
	links: ["name", "bus0", "bus1", "carrier", "p_nom"],
	generators: ["name", "bus", "carrier", "p_nom"],
	loads: ["name", "bus", "p_set"],
	storage_units: ["name", "bus", "carrier", "p_nom"],
	stores: ["name", "bus", "carrier", "e_nom"],
	carriers: ["name", "color", "nice_name"],
};

// Builds a column-aligned map from one object per component, as the server sends it:
// every column has one entry per component, and an unset value is null.
export function networkMap(
	rows: {
		[K in keyof Sections]?: Row<Sections[K]>[];
	},
): NetworkMap {
	const sections = Object.fromEntries(
		Object.entries(COLUMNS).map(([section, base]) => {
			const items = (rows[section as keyof Sections] ?? []) as Record<
				string,
				unknown
			>[];
			const keys = [
				...new Set([...base, ...items.flatMap((item) => Object.keys(item))]),
			];
			return [
				section,
				Object.fromEntries(
					keys.map((key) => [key, items.map((item) => item[key] ?? null)]),
				),
			];
		}),
	);
	return { version_id: "v2", ...sections } as NetworkMap;
}
