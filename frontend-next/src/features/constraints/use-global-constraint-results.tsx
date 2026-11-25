import { useLingui } from "@lingui/react/macro";
import type {
	FieldDescription,
	GlobalConstraintResult,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useMemo } from "react";
import type { DataGridCellProps, DataGridColumn } from "@/components/data-grid";
import { useNetworkResults } from "@/features/constraints/use-network-results";
import { type DraftRow, isDrafted } from "@/features/drafts/draft";
import { shownNumber } from "@/lib/format-number";
import { Badge } from "@/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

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
	nameNote: (row: DraftRow) => ReactNode;
	// While a read the table waits on is under way.
	loading: boolean;
	failure?: { detail?: string };
}

const NOTHING = () => undefined;

function figureOf(result: GlobalConstraintResult | undefined, field: Figure) {
	return result?.is_applied === true ? result[field] : null;
}

function NotApplied({ detail }: { detail: string | null }) {
	const { t } = useLingui();
	const label = t`Not applied`;
	if (detail === null) return <Badge variant="outline">{label}</Badge>;
	return (
		<Popover>
			<PopoverTrigger
				openOnHover
				render={
					<button
						type="button"
						className="flex shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
					/>
				}
			>
				<Badge variant="outline">{label}</Badge>
			</PopoverTrigger>
			<PopoverContent className="max-w-xs text-sm">{detail}</PopoverContent>
		</Popover>
	);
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
	const { t, i18n } = useLingui();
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
			row === undefined || isDrafted(row) ? undefined : globalOf(row.key),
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
				cellRenderer: ({ data: row }: DataGridCellProps<DraftRow>) => {
					const figure = figureOf(ownResult(row), field);
					if (figure === null)
						return <span className="text-foreground-faint">—</span>;
					if (typeof figure === "number") return shownNumber(i18n, figure);
					return figure ? <span className="text-brand">{t`Yes`}</span> : t`No`;
				},
				exportValue: (row) => figureOf(ownResult(row), field),
				equals: () => false,
				filter: field === "binding" ? "text" : "number",
				numeric: field !== "binding",
				initialWidth: 120,
				minWidth: 100,
				cellClass: "text-foreground-secondary",
			}),
		);
		return { [BESIDE]: columns };
	}, [t, i18n, ownResult, hints]);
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
			return result === undefined || result.is_applied ? null : (
				<NotApplied detail={result.detail} />
			);
		},
		[ownResult, shown],
	);
	return {
		beside,
		besideFields,
		nameNote,
		loading,
		...(failure !== undefined && { failure }),
	};
}
