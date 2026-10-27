import {
	ArrowCounterClockwiseIcon,
	ArrowLineDownIcon,
	CursorTextIcon,
} from "@phosphor-icons/react";
import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { cn } from "cn";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { TextEditor } from "#/features/components/grid/editors";
import { isSeriesCapable } from "#/features/components/grid/grid-fields";
import { SetCellsDialog } from "#/features/components/grid/set-cells-dialog";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import {
	singular,
	typeLabel,
	typeMaps,
} from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	type CellRange,
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridEditorProps,
	type DataGridMenuItem,
	type GridCell,
	type PastedCell,
	type PasteTarget,
	pastedCells,
} from "#/lib/data-grid";
import { formatCount, plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { getGetNetworkSuspenseQueryOptions } from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Separator } from "#/ui/components/separator";
import { Skeleton } from "#/ui/components/skeleton";
import { readValue } from "./csv";
import {
	badCells,
	type CellEdit,
	changedSeries,
	fallbackOf,
	type SeriesCells,
	type SeriesDraft,
	withEdits,
} from "./series-draft";
import { SeriesDraftBar } from "./series-draft-bar";
import {
	editSeriesDraft,
	useSeriesDraft,
	writeSeriesDraft,
} from "./series-draft-store";
import { CellProblems } from "./series-grid-tools";
import { attributeSeriesQueryOptions, versionParams } from "./series-read";
import { isReadOnly, ReadOnlyBadge, ShownVersion } from "./shown-version";
import {
	DownloadAllButton,
	UploadAllButton,
	WideTemplateButton,
	wideTemplate,
} from "./wide-series-actions";

// Without `version`, the network's current version.
export interface SeriesGridSearch {
	version?: string;
}

export function readSeriesGridSearch(
	search: Record<string, unknown>,
): SeriesGridSearch {
	return typeof search.version === "string" ? { version: search.version } : {};
}

export async function loadSeriesGridPage(
	queryClient: QueryClient,
	project: string,
	network: string,
	type: string,
	attribute: string,
	version?: string,
): Promise<void> {
	try {
		const [{ framework }] = await Promise.all([
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(
					project,
					network,
					versionParams(version),
				),
			),
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(project, network),
			),
		]);
		const types = await queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		);
		if (!types.items.some((item) => item.url_token === type)) {
			throw notFound();
		}
		const [description, rows] = await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, network, type, version),
			),
		]);
		const field = description.fields.find((item) => item.name === attribute);
		if (
			field === undefined ||
			!(isSeriesCapable(field) || isOutputSeries(field))
		) {
			throw notFound();
		}
		void queryClient.prefetchQuery(
			attributeSeriesQueryOptions(
				{ project, network, type, attribute, version },
				rows.items.length,
				field.is_output,
			),
		);
	} catch (error) {
		throw notFoundFrom(error, { project, network });
	}
}

type CellState = "held" | "fallback" | "empty" | "edited" | "invalid";

interface Cell {
	text: string;
	state: CellState;
}

interface TimestepRow {
	index: number;
	label: string;
	cells: Record<string, Cell>;
}

interface Column {
	component: string;
	held: readonly ExtendedFloat[] | undefined;
	fallback: ExtendedFloat | undefined;
}

const CELL_CLASSES: Record<CellState, string | undefined> = {
	held: undefined,
	fallback: "text-muted-foreground",
	empty: undefined,
	edited: "bg-warning-accent/15! font-semibold",
	invalid:
		"bg-destructive/15! font-semibold text-destructive ring-1 ring-destructive ring-inset",
};

function cellOf(
	{ held, fallback }: Column,
	index: number,
	edited: string | undefined,
): Cell {
	if (edited !== undefined) {
		return {
			text: edited,
			state: readValue(edited) === undefined ? "invalid" : "edited",
		};
	}
	const value = held?.[index];
	if (value !== undefined) {
		return { text: String(value), state: "held" };
	}
	return fallback === undefined
		? { text: "", state: "empty" }
		: { text: String(fallback), state: "fallback" };
}

function timestepRows(
	labels: readonly string[],
	columns: readonly Column[],
	edits: Readonly<Record<string, SeriesCells>>,
): TimestepRow[] {
	return labels.map((label, index) => ({
		index,
		label,
		cells: Object.fromEntries(
			columns.map((column) => [
				column.component,
				cellOf(column, index, edits[column.component]?.[index]),
			]),
		),
	}));
}

function ValueCell({ data, colDef }: DataGridCellProps<TimestepRow>) {
	const cell =
		colDef?.colId === undefined ? undefined : data?.cells[colDef.colId];
	return (
		<span aria-invalid={cell?.state === "invalid" || undefined}>
			{cell?.text}
		</span>
	);
}

const rowId = (row: TimestepRow) => String(row.index);

function valueColumns(
	range: CellRange | undefined,
	components: readonly string[],
): CellRange | undefined {
	const colIds =
		range?.colIds.filter((colId) => components.includes(colId)) ?? [];
	return range === undefined || colIds.length === 0
		? undefined
		: { rowIds: range.rowIds, colIds };
}

function cellsOf(
	{ rowIds, colIds }: CellRange,
	text: (colId: string) => string,
): PastedCell[] {
	return rowIds.flatMap((rowId) =>
		colIds.map((colId) => ({ rowId, colId, text: text(colId) })),
	);
}

const isOutputSeries = (field: FieldDescription) =>
	field.is_output && field.series_support !== "none";

const NO_EDITS: Record<string, SeriesCells> = {};

export function SeriesGridPage({
	project,
	network,
	type,
	attribute,
	version,
}: {
	project: string;
	network: string;
	type: string;
	attribute: string;
	version?: string;
}) {
	const { data: networkRead } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network, versionParams(version)),
	);
	const { data: current } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network),
	);
	const { framework } = networkRead;
	const { data: description } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const { data: saved } = useSuspenseQuery(
		componentRowsQueryOptions(project, network, type, version),
	);
	const field = description.fields.find((item) => item.name === attribute);
	const readOnly =
		field === undefined ||
		isReadOnly(field, networkRead.version_id, current.version_id);
	const series = useQuery(
		attributeSeriesQueryOptions(
			{ project, network, type, attribute, version },
			saved.items.length,
			field?.is_output,
		),
	);
	const loaded = useSeriesDraft(project, network);
	const draft = loaded?.draft;
	const edits =
		(readOnly ? undefined : draft?.changes[type]?.[attribute]) ?? NO_EDITS;
	const typeNames = useMemo(() => typeMaps(types.items).names, [types]);

	const held = series.data;
	const sources = useMemo<Column[]>(
		() =>
			field === undefined
				? []
				: saved.items.map((body) => ({
						component: body.name,
						held: held?.series[body.name],
						fallback: field.is_output
							? undefined
							: fallbackOf(field, body[attribute]),
					})),
		[field, saved, held, attribute],
	);
	const rows = useMemo(
		() => timestepRows(held?.timesteps ?? [], sources, edits),
		[held, sources, edits],
	);
	const base = held?.version_id;
	// The drafts before each action on this page, for Undo. They are whole drafts of
	// one network, so a move to another network (the page stays mounted) drops them.
	const [history, setHistory] = useState<(SeriesDraft | undefined)[]>([]);
	const [historyOf, setHistoryOf] = useState({ project, network });
	if (historyOf.project !== project || historyOf.network !== network) {
		setHistoryOf({ project, network });
		setHistory([]);
	}
	useEffect(() => {
		if (draft === undefined) {
			setHistory([]);
		}
	}, [draft]);
	const apply = useCallback(
		(edits: readonly CellEdit[]) => {
			if (base === undefined || edits.length === 0) {
				return;
			}
			editSeriesDraft(project, network, (current) => {
				setHistory((past) => [...past.slice(-19), current]);
				return withEdits(current, base, type, attribute, edits);
			});
		},
		[base, project, network, type, attribute],
	);
	const names = useMemo(
		() => sources.map(({ component }) => component),
		[sources],
	);
	const [shownRange, setShownRange] = useState<{
		key: string;
		range: CellRange | undefined;
	}>();
	const rangeKey = `${project}/${network}/${type}/${attribute}`;
	const range =
		shownRange?.key === rangeKey
			? valueColumns(shownRange.range, names)
			: undefined;
	const changeRange = useCallback(
		(range: CellRange | undefined) => setShownRange({ key: rangeKey, range }),
		[rangeKey],
	);
	// Read through a ref so a change of range does not rebuild the columns, which
	// would close an open editor.
	const latest = useRef({ rows, range });
	useLayoutEffect(() => {
		latest.current = { rows, range };
	});
	const write = useCallback(
		(cells: readonly PastedCell[]) => {
			const { rows } = latest.current;
			apply(
				cells.flatMap(({ rowId, colId, text }) => {
					const row = rows[Number(rowId)];
					const shown = row?.cells[colId];
					return row === undefined ||
						shown === undefined ||
						text.trim() === shown.text
						? []
						: [{ component: colId, index: row.index, text }];
				}),
			);
		},
		[apply],
	);
	const columns = useMemo<DataGridColumn<TimestepRow>[]>(() => {
		const edit = (component: string, row: TimestepRow, text: string) =>
			write([{ rowId: String(row.index), colId: component, text }]);
		const editAll = (component: string, row: TimestepRow, text: string) => {
			const { range } = latest.current;
			if (
				range?.rowIds.includes(String(row.index)) &&
				range.colIds.includes(component)
			) {
				write(cellsOf(range, () => text));
			} else {
				edit(component, row, text);
			}
		};
		const editor = (component: string) =>
			function SeriesCellEditor({
				row,
				close,
				cell,
			}: DataGridEditorProps<TimestepRow>) {
				return (
					<TextEditor
						label={`${component} at ${row.label}`}
						initial={row.cells[component]?.text ?? ""}
						numeric
						cell={cell}
						check={(text) => ({ value: text })}
						onCommit={(text) => edit(component, row, String(text))}
						onCommitAll={(text) => editAll(component, row, text)}
						close={close}
					/>
				);
			};
		return [
			{
				colId: "timestep",
				headerName: "Timestep",
				valueGetter: ({ data }) => data?.label,
				pinned: "left",
				width: 190,
				cellClass: "font-mono text-[0.8rem] text-muted-foreground",
			},
			...sources.map(
				({ component, held }): DataGridColumn<TimestepRow> => ({
					colId: component,
					headerName: component,
					headerSubtitle: [
						field?.unit ?? undefined,
						held === undefined ? "no series" : undefined,
					]
						.filter(Boolean)
						.join(" · "),
					valueGetter: ({ data }) => data?.cells[component]?.text,
					cellRenderer: ValueCell,
					numeric: true,
					sortable: false,
					width: 180,
					editable: !readOnly,
					...(readOnly ? {} : { editor: editor(component) }),
					cellClass: (row) =>
						cn(row && CELL_CLASSES[row.cells[component]?.state ?? "empty"]),
				}),
			),
		];
	}, [sources, field, write, readOnly]);

	const labelList = held?.timesteps ?? [];
	const [goTo, setGoTo] = useState<GridCell>();
	const paste = useCallback(
		(text: string, target: PasteTarget) => {
			const { cells, dropped } = pastedCells(text, target);
			write(cells);
			if (dropped > 0) {
				toast(
					`${plural(dropped, "pasted cell")} past the grid's edge left out.`,
				);
			}
		},
		[write],
	);
	const clear = useCallback(
		(cleared: CellRange) => {
			const range = valueColumns(cleared, names);
			if (range === undefined) {
				return;
			}
			const fallbacks = new Map(
				sources.map(({ component, fallback }) => [
					component,
					fallback === undefined ? "" : String(fallback),
				]),
			);
			write(cellsOf(range, (colId) => fallbacks.get(colId) ?? ""));
		},
		[names, sources, write],
	);
	const fillDown = (range: CellRange) => {
		const [first] = range.rowIds;
		if (first === undefined) {
			return;
		}
		write(
			cellsOf(
				{ rowIds: range.rowIds.slice(1), colIds: range.colIds },
				(colId) => rows[Number(first)]?.cells[colId]?.text ?? "",
			),
		);
	};
	const [setting, setSetting] = useState<CellRange>();
	const menuItems: DataGridMenuItem[] = readOnly
		? []
		: [
				{
					label: "Set selected cells…",
					icon: <CursorTextIcon />,
					onSelect: setSetting,
				},
			];
	const problems = badCells(edits);
	const elsewhere =
		changedSeries(draft).reduce(
			(count, { cells }) =>
				count +
				Object.values(cells).filter((text) => readValue(text) === undefined)
					.length,
			0,
		) - problems.length;

	const editedCount = Object.values(edits).reduce(
		(count, cells) => count + Object.keys(cells).length,
		0,
	);
	const labels = held?.timesteps.length ?? networkRead.timesteps?.length ?? 0;

	return (
		<>
			{draft !== undefined && !readOnly && (
				<SeriesDraftBar
					network={networkRead}
					draft={draft}
					typeNames={typeNames}
				/>
			)}
			<PageBody>
				<PageHeader>
					<PageHeaderHeading>
						<PageHeaderTitle className="flex items-baseline gap-2">
							<Mono>{attribute}</Mono>{" "}
							<span className="font-normal text-base text-muted-foreground">
								by timestep,{" "}
								{plural(
									saved.items.length,
									singular(description.component_type),
									typeLabel(type),
								)}
							</span>
						</PageHeaderTitle>
						<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
							<Link
								to="/projects/$project/networks/$name"
								params={{ project, name: network }}
								className="text-link"
							>
								{network}
							</Link>
							<Badge
								variant="outline"
								className="font-mono"
								render={
									<Link
										to="/projects/$project/networks/$name/components/$type"
										params={{ project, name: network, type }}
									/>
								}
							>
								{type}
							</Badge>
							<span>
								{[field?.unit, `${formatCount(labels)} timesteps`]
									.filter(Boolean)
									.join(" · ")}
							</span>
							{readOnly && (
								<>
									<ReadOnlyBadge />
									{networkRead.version_id != null && (
										<ShownVersion
											project={project}
											network={network}
											versionId={networkRead.version_id}
										/>
									)}
								</>
							)}
						</PageHeaderSubtitle>
					</PageHeaderHeading>
				</PageHeader>
				{series.isError ? (
					<Alert variant="destructive">
						<AlertTitle>Could not read the series.</AlertTitle>
						<AlertDescription>
							{readProblem(series.error)?.detail ?? "Try again later."}
						</AlertDescription>
					</Alert>
				) : held === undefined || (!readOnly && loaded === undefined) ? (
					<Skeleton className="h-64 w-full" />
				) : (
					<>
						{!readOnly && (
							<CellProblems
								cells={problems}
								labels={labelList}
								elsewhere={elsewhere}
								onGoTo={({ component, index }) =>
									setGoTo({ rowId: String(index), colId: component })
								}
							/>
						)}
						<DataGrid
							columns={columns}
							rows={rows}
							rowId={rowId}
							focusCell={goTo}
							cellRange
							onCellRangeChange={changeRange}
							menuItems={menuItems}
							{...(!readOnly && {
								onPaste: paste,
								onCellRangeClear: clear,
								onCellRangeFillDown: fillDown,
							})}
							actions={
								<>
									{!readOnly && (
										<>
											<Button
												variant="outline"
												size="sm"
												disabled={(range?.rowIds.length ?? 0) < 2}
												onClick={() => range && fillDown(range)}
											>
												<ArrowLineDownIcon data-icon="inline-start" />
												Fill down
											</Button>
											<Button
												variant="outline"
												size="sm"
												disabled={history.length === 0}
												onClick={() => {
													writeSeriesDraft(project, network, history.at(-1));
													setHistory((past) => past.slice(0, -1));
												}}
											>
												<ArrowCounterClockwiseIcon data-icon="inline-start" />
												Undo
											</Button>
										</>
									)}
									{field !== undefined && (
										<>
											{!readOnly && (
												<>
													<Separator orientation="vertical" className="h-5" />
													<WideTemplateButton
														template={wideTemplate(type, field, names)}
														labels={networkRead.timesteps ?? []}
													/>
												</>
											)}
											<DownloadAllButton
												network={networkRead}
												type={type}
												field={field}
												components={names}
												version={version}
											/>
											{!readOnly && (
												<UploadAllButton
													network={networkRead}
													type={type}
													componentType={description.component_type}
													field={field}
													components={names}
												/>
											)}
										</>
									)}
								</>
							}
							filterPlaceholder="Filter timesteps…"
							summary={
								editedCount === 0
									? undefined
									: `${plural(editedCount, "cell")} edited`
							}
							empty={
								<p className="text-muted-foreground text-sm">
									{network} has no time axis.
								</p>
							}
						/>
					</>
				)}
			</PageBody>
			<SetCellsDialog
				open={setting !== undefined}
				onClose={() => setSetting(undefined)}
				onSet={(text) => {
					if (setting !== undefined) {
						write(cellsOf(setting, () => text));
					}
				}}
			/>
		</>
	);
}
