import { useLingui } from "@lingui/react/macro";
import type {
	FieldDescription,
	GlobalConstraintResult,
} from "@tz-ps-conductor/sdk/generated/model";
import { createElement, type ReactNode, useMemo } from "react";
import {
	type DataGridCellProps,
	type DataGridColumn,
	OUTPUT_CELL_CLASS,
} from "@/components/data-grid";
import type { BesideFilterColumns } from "@/features/components/column-filters";
import {
	bindingFilter,
	figureFilter,
} from "@/features/constraints/constraint-fields";
import { GlobalConstraintFigure } from "@/features/constraints/global-constraint-figure";
import { NotApplied } from "@/features/constraints/not-applied";
import { useNetworkResults } from "@/features/constraints/use-network-results";
import type { DraftRow } from "@/features/drafts/draft";

type Figure = "value" | "slack" | "binding";

const FIGURES: readonly Figure[] = ["value", "slack", "binding"];

// Prefixed, so no field of the type can share a column's id.
const columnOf = (figure: Figure) => `result:${figure}`;

// The output the results follow, whose tick shows and hides them.
const BESIDE = "mu";

export interface GlobalConstraintResults {
	// The columns that follow a field's column, by the field's name.
	beside: Readonly<Record<string, DataGridColumn<DraftRow>[]>>;
	// The same columns as read-only outputs, for a write over a range.
	besideFields: readonly FieldDescription[];
	// How the page's column filters read them, by field as `beside` is, then column id.
	filterColumns: BesideFilterColumns;
	nameNote: (row: DraftRow) => ReactNode;
	// While a read the table waits on is under way.
	loading: boolean;
	failure?: { detail?: string };
}

const NOTHING = () => undefined;

function figureOf(result: GlobalConstraintResult | undefined, field: Figure) {
	return result?.is_applied === true ? result[field] : null;
}

export interface GlobalConstraintResultsOptions {
	project: string;
	name: string;
	// The version the rows are read at, and whether its solve succeeded.
	versionId: string | undefined;
	solved: boolean;
	shown: boolean;
}

/** The Global constraints table's results beside `mu`, read at the rows' own version. */
export function useGlobalConstraintResults({
	project,
	name,
	versionId,
	solved,
	shown,
}: GlobalConstraintResultsOptions): GlobalConstraintResults {
	const { t } = useLingui();
	const read = shown && solved;
	const { data, loading, failure } = useNetworkResults(
		project,
		name,
		versionId,
		read,
	);
	const globalOf = useMemo(() => {
		if (data === undefined) return NOTHING;
		const byName = new Map(
			(data.global_constraints ?? []).map((each) => [each.name, each]),
		);
		return (key: string) => byName.get(key);
	}, [data]);
	// A row the draft changes has no results of its own.
	const ownResult = useMemo(
		() => (row: DraftRow | undefined) =>
			row === undefined || row.status !== undefined
				? undefined
				: globalOf(row.key),
		[globalOf],
	);
	const hints = useMemo(
		(): Record<Figure, string> => ({
			value: t`Value`,
			slack: t`Slack`,
			binding: t`Binding`,
		}),
		[t],
	);
	const beside = useMemo(() => {
		const columns = FIGURES.map(
			(field): DataGridColumn<DraftRow> => ({
				colId: columnOf(field),
				headerName: field,
				headerHint: hints[field],
				exportHeader: field,
				valueGetter: ({ data: row }) => {
					const figure = figureOf(ownResult(row), field);
					if (typeof figure !== "boolean") return figure;
					return figure ? t`Yes` : t`No`;
				},
				cellRenderer: ({ data: row }: DataGridCellProps<DraftRow>) =>
					createElement(GlobalConstraintFigure, {
						figure: figureOf(ownResult(row), field),
					}),
				// A spreadsheet reads 1 and 0, as the custom constraints' export writes binding.
				exportValue: (row) => {
					const figure = figureOf(ownResult(row), field);
					return typeof figure === "boolean" ? (figure ? 1 : 0) : figure;
				},
				equals: () => false,
				filter: field === "binding" ? "text" : "number",
				numeric: field !== "binding",
				initialWidth: 120,
				minWidth: 100,
				cellClass: `${OUTPUT_CELL_CLASS} text-foreground-secondary`,
			}),
		);
		return { [BESIDE]: columns };
	}, [t, ownResult, hints]);
	const unread = !read || data === undefined;
	const reading = read && data === undefined;
	const filterColumns = useMemo(
		() => ({
			[BESIDE]: {
				...Object.fromEntries(
					FIGURES.filter((field) => field !== "binding").map((field) => [
						columnOf(field),
						figureFilter(
							field,
							(row) => figureOf(ownResult(row), field),
							reading,
						),
					]),
				),
				[columnOf("binding")]: bindingFilter((row) => {
					const result = ownResult(row);
					return result?.is_applied === true ? result.binding : null;
				}, unread),
			},
		}),
		[ownResult, unread, reading],
	);
	const besideFields = useMemo(
		() =>
			FIGURES.map(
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
			),
		[hints],
	);
	const nameNote = useMemo(
		() => (row: DraftRow) => {
			if (!shown) return null;
			const result = ownResult(row);
			return result === undefined || result.is_applied
				? null
				: createElement(NotApplied, { detail: result.detail });
		},
		[ownResult, shown],
	);
	return {
		beside,
		besideFields,
		filterColumns,
		nameNote,
		loading,
		...(failure !== undefined && { failure }),
	};
}
