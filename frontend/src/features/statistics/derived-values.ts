import type { I18n } from "@lingui/core";
import { queryOptions } from "@tanstack/react-query";
import type {
	DerivedValueCellRow,
	DerivedValueCells,
	ExtendedFloat,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsQueryKey,
	getNetworkDerivedValueResults,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import Papa from "papaparse";
import { guardFormula } from "@/components/data-grid/formula-guard";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { problemOf } from "@/lib/errors";
import { shownNumber } from "@/lib/format-number";

type Cell = ExtendedFloat | null | undefined;

export const isNotSolved = (error: unknown) =>
	problemOf(error)?.type === "/problems/network-not-solved";

/**
 * Whether the version the network names holds results, read from the network alone.
 *
 * The server's refusal is the better answer, so this is for the reads that never happen:
 * a server that keeps no measures makes none of them. An imported version holds results
 * and no run, and a version solved here holds both.
 */
export const holdsResults = (network: Network) =>
	network.status === "succeeded" || network.results_run_id != null;

export function derivedValuesQueryOptions(
	project: string,
	name: string,
	version: string | null | undefined,
	runId: string | undefined,
	{ computing, probeFailed }: { computing: boolean; probeFailed: boolean },
) {
	// An unversioned warehouse keeps one version, which a read with none names; there a
	// new solve changes only the run, so the run is part of the key. It comes after the
	// SDK's key, which a write invalidates by its path.
	const params = version ? { version } : undefined;
	return queryOptions({
		queryKey: [
			...getGetNetworkDerivedValueResultsQueryKey(project, name, params),
			{ run: runId },
		],
		queryFn: ({ signal }) =>
			getNetworkDerivedValueResults(project, name, params, { signal }),
		refetchInterval: computing || probeFailed ? RUN_POLL_MS : false,
	});
}

const SPECIAL = { Infinity: "∞", "-Infinity": "−∞", NaN: "NaN" } as const;

export function cellText(i18n: I18n, cell: Cell) {
	if (cell === null || cell === undefined) return "—";
	return typeof cell === "number" ? shownNumber(i18n, cell) : SPECIAL[cell];
}

// A component is named within its type, so two types may share a name.
export const componentKey = ({
	component_type: type,
	component,
}: Pick<DerivedValueCellRow, "component_type" | "component">) =>
	`${type ?? ""}\u0000${component ?? ""}`;

export interface ComponentChoice {
	key: string;
	component: string;
	componentType: string | null;
	sharedName: boolean;
}

export function componentChoices(
	rows: readonly DerivedValueCellRow[],
): ComponentChoice[] {
	const typesOf = new Map<string, Set<string | null>>();
	for (const { component, component_type } of rows) {
		const types = typesOf.get(component ?? "") ?? new Set();
		types.add(component_type);
		typesOf.set(component ?? "", types);
	}
	return rows.map((row) => ({
		key: componentKey(row),
		component: row.component ?? "",
		componentType: row.component_type,
		sharedName: (typesOf.get(row.component ?? "")?.size ?? 0) > 1,
	}));
}

export interface StatisticRow {
	id: string;
	componentType: string | null;
	component: string | null;
	timestep: string | null;
	value: Cell;
}

/** `picked` is the component a value over components and time is read for. */
export function statisticRows(
	{ dimensions, rows }: DerivedValueCells,
	timesteps: readonly string[],
	picked: string | undefined,
): StatisticRow[] {
	if (!dimensions.includes("time"))
		return rows.map((row) => ({
			id: componentKey(row),
			componentType: row.component_type,
			component: row.component,
			timestep: null,
			value: row.total,
		}));
	const row = dimensions.includes("components")
		? rows.find((each) => componentKey(each) === picked)
		: rows[0];
	if (row === undefined) return [];
	return timesteps.map((timestep, at) => ({
		id: String(at),
		componentType: null,
		component: null,
		timestep,
		value: row.values?.[at],
	}));
}

/** The CSV's file name: the free-text statistic name is kept to what any file system holds. */
export function statisticFileName(network: string, name: string) {
	const safe = `${network}-${name}`.replace(/[\\/:*?"<>|]/g, "-");
	return `${safe}.csv`;
}

// A spreadsheet reads these as numbers; `guardFormula` would turn "-Infinity" to text.
const csvCell = (cell: Cell) =>
	cell === null || cell === undefined ? "" : String(cell);

/** Every component and timestep a statistic holds, a cell the version lacks left empty. */
export function statisticCsv(
	name: string,
	unit: string,
	{ dimensions, rows }: DerivedValueCells,
	timesteps: readonly string[],
): string {
	const byComponent = dimensions.includes("components");
	const overTime = dimensions.includes("time");
	const keys = [
		...(byComponent ? ["component_type", "component"] : []),
		...(overTime ? ["timestep"] : []),
	];
	const header = unit === "" ? name : `${name} (${unit})`;
	return Papa.unparse({
		fields: [
			...keys,
			guardFormula(
				keys.some((key) => key.toLowerCase() === header.toLowerCase())
					? `${header} (value)`
					: header,
			),
		],
		data: rows.flatMap((row) => {
			const own = byComponent
				? [
						guardFormula(row.component_type ?? ""),
						guardFormula(row.component ?? ""),
					]
				: [];
			return overTime
				? timesteps.map((timestep, at) => [
						...own,
						guardFormula(timestep),
						csvCell(row.values?.[at]),
					])
				: [[...own, csvCell(row.total)]];
		}),
	});
}
