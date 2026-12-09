import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { createElement, useEffect, useMemo, useRef } from "react";
import {
	type DataGridCellProps,
	type DataGridColumn,
	OUTPUT_CELL_CLASS,
} from "@/components/data-grid";
import type { BesideFilterColumns } from "@/features/components/column-filters";
import { RESULT_FIGURES } from "@/features/constraints/constants";
import {
	bindingFilter,
	figureFilter,
	resultFigureHints,
} from "@/features/constraints/constraint-fields";
import { ConstraintResultFigure } from "@/features/constraints/constraint-result-figure";
import {
	type Figures,
	type ShownResult,
	shownResult,
} from "@/features/constraints/constraint-results";
import { useNetworkResults } from "@/features/constraints/use-network-results";
import type { DraftRow } from "@/features/drafts/draft";

type Figure = keyof Figures;

// Prefixed, so no field of the type can share a column's id.
const columnOf = (figure: Figure) => `result:${figure}`;

const BESIDE = "expression";

export interface ConstraintResults {
	// The columns that follow a field's column, by the field's name.
	beside: Readonly<Record<string, DataGridColumn<DraftRow>[]>>;
	// The same columns as read-only outputs, for a write over a range.
	besideFields: readonly FieldDescription[];
	// How the page's column filters read them, by field as `beside` is, then column id.
	filterColumns: BesideFilterColumns;
	// None for a row the draft changes, and none until read.
	resultOf: (row: DraftRow) => ShownResult | undefined;
	// While a read the table waits on is under way.
	loading: boolean;
	failure?: { detail?: string };
}

export interface ConstraintResultsOptions {
	project: string;
	name: string;
	// The version the rows are read at, and whether its solve succeeded.
	versionId: string | undefined;
	solved: boolean;
	shown: boolean;
	onOpenCells: (row: DraftRow, colId: string) => void;
}

const NOTHING = () => undefined;

// What a sort and a filter read: a constraint's figure, or the summary its row shows of
// its cells, but for how many there are.
function sortValue(result: ShownResult | undefined, field: Figure) {
	if (result?.kind === "one") return result.figures[field];
	if (result?.kind !== "cells") return null;
	if (field === "slack") return result.slack;
	if (field === "dual") return result.dual;
	return null;
}

// How many cells bind, of how many: one for a constraint with one row.
function bindingCount(
	result: ShownResult | undefined,
): [binds: number, of: number] | null {
	if (result?.kind === "one")
		return result.figures.binding === null
			? null
			: [result.figures.binding ? 1 : 0, 1];
	return result?.kind === "cells" ? [result.binds, result.cells.length] : null;
}

function byBinding(
	a: ShownResult | undefined,
	b: ShownResult | undefined,
): number {
	const left = bindingCount(a);
	const right = bindingCount(b);
	if (left === null || right === null)
		return left === right ? 0 : left === null ? -1 : 1;
	return left[0] - right[0] || left[1] - right[1];
}

/** The custom constraints' results beside their expression, read at the rows' own version. */
export function useConstraintResults({
	project,
	name,
	versionId,
	solved,
	shown,
	onOpenCells,
}: ConstraintResultsOptions): ConstraintResults {
	const { t, i18n } = useLingui();
	const read = shown && solved;
	const { data, loading, failure } = useNetworkResults(
		project,
		name,
		versionId,
		read,
	);
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled: read,
	});
	const runValues = capabilities.data?.run_measures;
	const byName = useMemo(() => {
		if (data === undefined) return NOTHING;
		const results = new Map(
			(data.constraints ?? []).map((each) => [
				each.name,
				shownResult(each, data.snapshots),
			]),
		);
		// A constraint with a row per cell is left out where the storage keeps no run
		// values.
		const missing: ShownResult | undefined =
			runValues?.is_available === false
				? { kind: "note", text: runValues.detail }
				: undefined;
		return (key: string) => results.get(key) ?? missing;
	}, [data, runValues]);
	const resultOf = useMemo(
		() => (row: DraftRow | undefined) =>
			row === undefined || row.status !== undefined
				? undefined
				: byName(row.key),
		[byName],
	);
	const unread = !read || data === undefined;
	const reading = read && data === undefined;
	const filterColumns = useMemo(
		() => ({
			[BESIDE]: {
				...Object.fromEntries(
					RESULT_FIGURES.filter((field) => field !== "binding").map((field) => [
						columnOf(field),
						figureFilter(
							field,
							(row) => {
								const result = resultOf(row);
								return field === "value" && result?.kind === "cells"
									? "cells"
									: sortValue(result, field);
							},
							reading,
						),
					]),
				),
				[columnOf("binding")]: bindingFilter((row) => {
					const result = resultOf(row);
					return result?.kind === "cells"
						? [result.binds, result.cells.length]
						: result?.kind === "one"
							? result.figures.binding
							: null;
				}, unread),
			},
		}),
		[resultOf, unread, reading],
	);
	const openCells = useRef(onOpenCells);
	useEffect(() => {
		openCells.current = onOpenCells;
	}, [onOpenCells]);
	const { beside, besideFields } = useMemo(() => {
		const hints = resultFigureHints();
		const columns = RESULT_FIGURES.map(
			(field): DataGridColumn<DraftRow> => ({
				colId: columnOf(field),
				headerName: field,
				headerHint: hints[field],
				exportHeader: field,
				valueGetter: ({ data: row }) => {
					const result = resultOf(row);
					if (field === "binding" && result?.kind === "cells") {
						const binds = i18n.number(result.binds);
						const of = i18n.number(result.cells.length);
						return t`${binds} of ${of}`;
					}
					const figure = sortValue(result, field);
					if (typeof figure !== "boolean") return figure;
					return figure ? t`Yes` : t`No`;
				},
				cellRenderer: ({ data: row }: DataGridCellProps<DraftRow>) =>
					row === undefined
						? null
						: createElement(ConstraintResultFigure, {
								result: resultOf(row),
								field,
								onOpenCells: () => openCells.current(row, columnOf(field)),
							}),
				// A spreadsheet reads 1 and 0, as the cells' CSV writes binding.
				exportValue: (row) => {
					const result = resultOf(row);
					if (result?.kind !== "one") return null;
					const figure = result.figures[field];
					return typeof figure === "boolean" ? (figure ? 1 : 0) : figure;
				},
				...(field === "binding" && {
					comparator: (_a, _b, nodeA, nodeB) =>
						byBinding(resultOf(nodeA.data), resultOf(nodeB.data)),
				}),
				onOpen: (row: DraftRow) => {
					if (resultOf(row)?.kind === "cells")
						openCells.current(row, columnOf(field));
				},
				equals: () => false,
				filter: field === "binding" ? "text" : "number",
				numeric: field !== "binding",
				initialWidth: 130,
				minWidth: 110,
				cellClass: `${OUTPUT_CELL_CLASS} text-foreground-secondary`,
			}),
		);
		const fields = RESULT_FIGURES.map(
			(field): FieldDescription => ({
				name: columnOf(field),
				display_name: hints[field],
				value_type: field === "binding" ? "bool" : "float",
				unit: null,
				default: null,
				required: false,
				series_support: "none",
				is_output: true,
				kind: "result",
				curve: null,
				references: null,
				default_rank: null,
				group: "constraint",
				paired_input: null,
			}),
		);
		return { beside: { [BESIDE]: columns }, besideFields: fields };
	}, [t, i18n, resultOf]);
	return {
		beside,
		besideFields,
		filterColumns,
		resultOf,
		loading,
		...(failure !== undefined && { failure }),
	};
}
