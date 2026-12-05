import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type {
	GroupedValues,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	useCallback,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { createChartStore } from "@/components/chart";
import {
	DataGrid,
	type DataGridColumn,
	type DataGridHandle,
} from "@/components/data-grid";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import {
	columnWidth,
	HELP_ROOM,
	headerWidth,
} from "@/features/components/utils";
import { FieldHelp } from "@/features/forms/field-help";
import { hasFieldHelp } from "@/features/forms/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import { typeLabel, typePlural } from "@/features/networks/utils";
import type { CardSearch } from "@/features/shell/tab-links";
import {
	calculate,
	isCalculated,
} from "@/features/visualisation/calculated-columns";
import {
	formulaSettings,
	keepsRow,
	ROWS_FILTER_OPTIONS,
	tableGridFilters,
	tableQuery,
	tableTitle,
	VALUE_FILTER_OPTIONS,
	withColumns,
	withGridFilters,
} from "@/features/visualisation/cards";
import { ChartCardExport } from "@/features/visualisation/chart-card-export";
import { ChartCardState } from "@/features/visualisation/chart-card-state";
import { dataCsv } from "@/features/visualisation/csv";
import {
	CustomiseButton,
	type CustomiseCatalogue,
} from "@/features/visualisation/customise";
import type {
	Formula,
	TableCard as TableCardContent,
	TableColumn,
} from "@/features/visualisation/model";
import { useChartExport } from "@/features/visualisation/use-chart-export";
import { useNearViewport } from "@/features/visualisation/use-near-viewport";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import {
	answeredNumber,
	divides,
	groupingsOf,
	groupLabels,
	nameOf,
	plainAttribute,
} from "@/features/visualisation/utils";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import { Maximize2Icon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const TOTAL = "\u0000total";
const EMPTY = "\u0000empty";

interface TableRow {
	id: string;
	label: string;
	/** Whether the row stands for components with no value for the rows' key. */
	empty?: boolean;
	colour?: string;
	values: (number | null)[];
}

// Empty values stay last whichever way a column sorts; the grid turns the answer round
// for a descending sort.
function ordered(a: number | null, b: number | null, descending: boolean) {
	const apart = Number(a === null) - Number(b === null);
	if (apart !== 0) return descending ? -apart : apart;
	return (a ?? 0) - (b ?? 0);
}

// Names in natural order (DE0 2 before DE0 10), the empty group last.
function named(
	rowA: TableRow | undefined,
	rowB: TableRow | undefined,
	descending: boolean,
) {
	const apart = Number(rowA?.empty ?? false) - Number(rowB?.empty ?? false);
	if (apart !== 0) return descending ? -apart : apart;
	return (rowA?.label ?? "").localeCompare(rowB?.label ?? "", undefined, {
		numeric: true,
	});
}

/** A row's values with each calculated column worked out from the formula columns beside it. */
function withCalculations(
	columns: readonly TableColumn[],
	values: readonly (number | null)[],
): (number | null)[] {
	return columns.map((column, index) =>
		isCalculated(column)
			? calculate(
					column.expression,
					column.inputs.map((id) => {
						const at = columns.findIndex((other) => other.id === id);
						return at < 0 ? null : (values[at] ?? null);
					}),
				)
			: (values[index] ?? null),
	);
}

export interface TableCardProps {
	network: Network;
	card: TableCardContent;
	catalogue: CustomiseCatalogue;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	handle?: ReactNode;
	menu?: ReactNode;
	/** Opens the card's editor; left out in the editor itself. */
	onEdit?: (search?: CardSearch) => void;
	onChange: (card: TableCardContent) => void;
}

/**
 * The answer's part for a formula, found by its expression: an earlier answer, kept
 * while a new one is read, may hold other formulas.
 */
const answerFor = (answer: GroupedValues | undefined, expression: string) =>
	!answer
		? undefined
		: answer.columns.length > 0
			? answer.columns.find((column) => column.expression === expression)
			: answer.expression === expression
				? answer
				: undefined;

/** A formula's values, laid out along the answer's one grouping. */
const columnValues = (answer: GroupedValues, expression: string) =>
	(answerFor(answer, expression)?.series?.[0]?.values ?? []).map((value) =>
		answeredNumber(value ?? null),
	);

export function TableCard({
	network,
	card,
	catalogue,
	carriers,
	handle,
	menu,
	onEdit,
	onChange,
}: TableCardProps) {
	const { t, i18n } = useLingui();
	const titleId = useId();
	const page = usePageFilter();
	const [ref, near] = useNearViewport<HTMLElement>();
	const title = tableTitle(i18n, card, catalogue.descriptions);
	const body = tableQuery(card, network.framework, page);
	const query = useQuery({
		...valuesQueryOptions(network.project, network.name, network, body ?? {}),
		enabled: near && body !== undefined,
		// A column added or moved shows at once, its values found by formula.
		placeholderData: (previous) =>
			previous?.keys[0]?.by === card.group_by ? previous : undefined,
	});
	const answer = query.data;
	const type = catalogue.types.find(
		({ component_type }) => component_type === card.component_type,
	);
	const typeName = type && typeLabel(type.url_token);
	const rowsName =
		groupingsOf(i18n, [card.component_type], catalogue.descriptions, true).find(
			({ key }) => key === card.group_by,
		)?.label ?? card.group_by;
	// A column of one attribute is headed as the Components grid heads that attribute.
	const fieldOf = useCallback(
		(formula: Formula | undefined) => {
			const attribute = formula && plainAttribute(formula.expression);
			return catalogue.descriptions
				.find(({ component_type }) => component_type === card.component_type)
				?.fields.find(({ name }) => name === attribute);
		},
		[catalogue.descriptions, card.component_type],
	);
	const headers = useMemo(
		() =>
			card.columns.map((formula) => {
				const unit =
					formula.unit ??
					(isCalculated(formula)
						? undefined
						: answerFor(answer, formula.expression)?.unit);
				const name = nameOf(i18n, formula);
				return unit ? i18n._(msg`${name} (${unit})`) : name;
			}),
		[card.columns, answer, i18n],
	);
	// A mean of means is not the mean, nor a sum of ratios the ratio.
	const summed = useMemo(
		() =>
			card.columns.map(
				(column) =>
					!isCalculated(column) &&
					answer?.aggregate === "sum" &&
					!divides(column.expression),
			),
		[card.columns, answer],
	);
	const rows = useMemo((): TableRow[] => {
		const key = answer?.keys[0];
		if (!answer || !key) return [];
		const labels = groupLabels(i18n, key, carriers);
		const values = card.columns.map((column) =>
			isCalculated(column) ? [] : columnValues(answer, column.expression),
		);
		const made = key.values.map((value, at) => ({
			id: value === null ? EMPTY : value,
			label: labels[at] ?? "",
			empty: value === null,
			colour:
				key.by === "carrier" && value !== null
					? carriers.get(value)?.colour
					: undefined,
			values: withCalculations(
				card.columns,
				values.map((column) => column[at] ?? null),
			),
		}));
		const kept = made.filter((row) =>
			keepsRow(card.row_filter ?? [], card.columns, {
				name: row.empty ? null : row.label,
				values: row.values,
			}),
		);
		const sort = card.sort;
		if (!sort) return kept;
		const sign = sort.descending ? -1 : 1;
		const column = sort.column;
		return kept.sort(
			(a, b) =>
				sign *
				(column === null
					? named(a, b, sort.descending)
					: ordered(
							a.values[column] ?? null,
							b.values[column] ?? null,
							sort.descending,
						)),
		);
	}, [answer, card.columns, card.sort, card.row_filter, carriers, i18n]);
	const gridFilters = useMemo(() => tableGridFilters(card), [card]);
	const filtered = (card.row_filter ?? []).length > 0;
	const totalLabel = t`Total`;
	const total = useMemo(
		(): TableRow[] =>
			card.total && rows.length > 0
				? [
						{
							id: TOTAL,
							label: totalLabel,
							// A calculated column's total is its formula over the totals.
							values: withCalculations(
								card.columns,
								summed.map((sums, index) => {
									const numbers = rows.flatMap(
										({ values }) => values[index] ?? [],
									);
									return sums && numbers.length > 0
										? numbers.reduce((sum, value) => sum + value, 0)
										: null;
								}),
							),
						},
					]
				: [],
		[rows, card.total, card.columns, summed, totalLabel],
	);
	const columns = useMemo(
		(): DataGridColumn<TableRow>[] => [
			{
				colId: "group",
				headerName: rowsName,
				pinned: "left",
				lockPosition: "left",
				suppressMovable: true,
				filter: "text",
				filterOptions: ROWS_FILTER_OPTIONS,
				filterValueGetter: ({ data }) => (data?.empty ? null : data?.label),
				cellClass: "font-medium",
				sortingOrder: ["asc", "desc"],
				comparator: (_a, _b, rowA, rowB, descending) =>
					named(rowA.data, rowB.data, descending),
				valueGetter: ({ data }) => data?.label,
				cellRenderer: ({ data }: { data?: TableRow }) => (
					<span className="flex min-w-0 items-center gap-1.5">
						{data?.colour && (
							<span
								aria-hidden
								className="size-2 shrink-0 rounded-xs"
								style={{ background: data.colour }}
							/>
						)}
						<span className="truncate">{data?.label}</span>
					</span>
				),
			},
			...headers.map((headerName, index): DataGridColumn<TableRow> => {
				const percent = card.columns[index]?.percent === true;
				const field = fieldOf(card.columns[index]);
				const help = field !== undefined && hasFieldHelp(field);
				const beside = help ? HELP_ROOM : 0;
				return {
					colId: card.columns[index]?.id,
					headerName,
					headerHint: field?.display_name,
					...(help && {
						headerEnd: (
							<FieldHelp
								label={field.display_name}
								attribute={field.name}
								unit={field.unit}
								description={field.description}
							/>
						),
					}),
					numeric: true,
					nameAtStart: true,
					initialWidth: columnWidth(headerName, beside),
					minWidth: headerWidth(headerName, beside),
					lockPinned: true,
					filter: "number",
					filterOptions: VALUE_FILTER_OPTIONS,
					sortingOrder: ["desc", "asc"],
					comparator: (a, b, _rowA, _rowB, descending) =>
						ordered(a, b, descending),
					valueGetter: ({ data }) => data?.values[index] ?? null,
					valueFormatter: ({ value, data }) =>
						value === null
							? data?.id === TOTAL
								? ""
								: "—"
							: i18n.number(
									value,
									percent
										? { style: "percent", maximumFractionDigits: 1 }
										: Math.abs(value) < 1
											? { maximumSignificantDigits: 6 }
											: { maximumFractionDigits: 3 },
								),
				};
			}),
		],
		[headers, rowsName, card.columns, i18n, fieldOf],
	);
	const grid = useRef<DataGridHandle>(null);
	const [store] = useState(() => createChartStore());
	const exporter = useChartExport({
		network: network.name,
		title,
		subtitle: [],
		notes: [],
		csv: async () =>
			dataCsv(
				{
					columns: [rowsName, ...headers],
					rows: [
						...rows.filter(({ id }) => grid.current?.isShown(id) ?? true),
						...total,
					].map(({ label, values }) => ({
						labels: [label],
						values,
					})),
				},
				false,
			),
		store,
	});
	const problem = problemOf(query.error);
	const failed = problem?.detail
		? card.columns.find(
				(column) =>
					!isCalculated(column) && problem.detail?.includes(column.expression),
			)
		: undefined;
	const refused = problem?.errors?.[0]?.message;
	const typeNoun = typePlural(catalogue.framework, card.component_type);
	const ignored =
		page.conditions.length > 0 ? (answer?.ignored_page_keys ?? []) : [];
	let content: ReactNode;
	if (body === undefined)
		content = (
			<ChartCardState title={t`Set up this table`}>
				{t`Pick a component and add a column to start.`}
			</ChartCardState>
		);
	else if (problem?.type === "/problems/invalid-derived-values")
		content = (
			<ChartCardState
				title={
					failed
						? t`The ${nameOf(i18n, failed)} column could not be worked out`
						: t`This formula could not be worked out`
				}
			>
				{problem.detail}
			</ChartCardState>
		);
	else if (problem?.type === "/problems/validation-failed" && refused)
		content = (
			<ChartCardState title={t`This table could not be worked out`}>
				{refused}
			</ChartCardState>
		);
	else if (query.error)
		content = (
			<ChartCardState>
				<ReadFailed
					error={query.error}
					onRetry={() => void query.refetch()}
					className="items-center"
				/>
			</ChartCardState>
		);
	else if (!answer)
		content = (
			<div role="status" aria-label={t`Loading ${title}`} className="p-4">
				<Skeleton className="h-full min-h-20 w-full bg-foreground/8" />
			</div>
		);
	else if (rows.length === 0 && !filtered)
		content = (
			<ChartCardState
				title={
					card.filter || page.conditions.length > 0
						? t`No ${typeNoun} match these filters`
						: t`Nothing to show`
				}
			/>
		);
	else
		content = (
			<DataGrid<TableRow>
				ref={grid}
				aria-label={title}
				look="sheet"
				framed={false}
				fitContent
				cellRange
				columns={columns}
				rows={rows}
				pinnedBottomRows={total}
				filters={gridFilters}
				onFiltersChange={(filters) => onChange(withGridFilters(card, filters))}
				noRows={t`No ${typeNoun} match these filters`}
				rowId={({ id }) => id}
				sortOnClient
				rowClasses={{ "**:font-semibold": ({ id }) => id === TOTAL }}
				sort={
					card.sort && {
						colId:
							card.sort.column === null
								? "group"
								: (card.columns[card.sort.column]?.id ?? "group"),
						direction: card.sort.descending ? "desc" : "asc",
					}
				}
				onSortChange={(sort) =>
					onChange({
						...card,
						sort: sort && {
							column:
								sort.colId === "group"
									? null
									: card.columns.findIndex(({ id }) => id === sort.colId),
							descending: sort.direction === "desc",
						},
					})
				}
				onColumnOrderChange={(ids) => {
					const moved = ids.flatMap(
						(id) => card.columns.find((formula) => formula.id === id) ?? [],
					);
					if (moved.some((formula, at) => formula !== card.columns[at]))
						onChange(withColumns(card, moved));
				}}
			/>
		);
	return (
		<section
			ref={ref}
			data-slot="table-card"
			aria-labelledby={titleId}
			className="@container flex size-full min-w-0 flex-col overflow-hidden rounded-lg border bg-card"
		>
			<header className="flex min-w-0 shrink-0 items-center gap-2 border-b px-4 py-2.5 text-sm">
				{handle}
				{type && (
					<>
						<ComponentGlyph glyph={type.display.glyph} />
						<span className="shrink-0 font-medium @max-md:hidden">
							{typeName}
						</span>
						<span aria-hidden className="text-muted-foreground @max-md:hidden">
							/
						</span>
					</>
				)}
				<h2 id={titleId} className="flex min-w-0 font-medium">
					<OverflowTooltip
						text={title}
						focusable
						render={<span className="truncate" />}
					/>
				</h2>
				<div className="ms-auto flex shrink-0 items-center gap-3 @max-2xl:gap-1">
					{onEdit && (
						<CustomiseButton
							settings={formulaSettings(card)}
							catalogue={catalogue}
							network={network}
							folded
							onClick={() => onEdit()}
						/>
					)}
					<ChartCardExport
						disabled={rows.length === 0 || exporter.busy}
						noImage
						csvOnly
						folded
						onExport={exporter.run}
					/>
					{onEdit && (
						<Tooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label={t`Full view`}
										onClick={() => onEdit({ panel: "hidden" })}
									/>
								}
							>
								<Maximize2Icon />
							</TooltipTrigger>
							<TooltipContent>{t`Full view`}</TooltipContent>
						</Tooltip>
					)}
					{menu}
				</div>
			</header>
			<div className="flex min-h-0 flex-1 flex-col">{content}</div>
			{ignored.length > 0 && (
				<div className="flex shrink-0 flex-col gap-0.5 border-t px-4 py-2 text-muted-foreground text-xs">
					{ignored.map((key) => (
						<span key={key}>{t`Not filtered by ${key}`}</span>
					))}
				</div>
			)}
			{exporter.frame}
		</section>
	);
}
