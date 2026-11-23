import type { NetworkMap } from "@tz-ps-conductor/sdk/generated/model";

type Sections = Omit<NetworkMap, "version_id">;
type Row<S> = { [K in keyof S]?: S[K] extends (infer V)[] ? V : unknown };
type Port = `bus${number}`;
type Rows = { [K in keyof Sections]?: Row<Sections[K]>[] } & {
	links?: (Row<Sections["links"]> & {
		[port: Port]: string | null | undefined;
	})[];
};

// A link's ports beyond bus1 travel under `ports`, as the API sends them.
const EXTRA_PORT = /^bus(?:[2-9]|[1-9]\d+)$/;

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

export function networkMap(rows: Rows): NetworkMap {
	const sections = Object.fromEntries(
		Object.entries(COLUMNS).map(([section, base]) => {
			const items = (rows[section as keyof Sections] ?? []) as Record<
				string,
				unknown
			>[];
			const keys = [
				...new Set([...base, ...items.flatMap((item) => Object.keys(item))]),
			];
			const column = (key: string) => [
				key,
				items.map((item) => item[key] ?? null),
			];
			if (section !== "links")
				return [section, Object.fromEntries(keys.map(column))];
			return [
				section,
				{
					...Object.fromEntries(
						keys.filter((key) => !EXTRA_PORT.test(key)).map(column),
					),
					ports: Object.fromEntries(
						keys.filter((key) => EXTRA_PORT.test(key)).map(column),
					),
				},
			];
		}),
	);
	return { version_id: "v2", ...sections } as NetworkMap;
}
