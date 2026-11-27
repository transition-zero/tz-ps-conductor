import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type {
	ComponentTypeDescription,
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { type Ref, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	type CellRange,
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
	type DataGridMenuItem,
	type DataGridOwnMenuItems,
	type PastedCell,
} from "@/components/data-grid";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { useTypeName } from "@/features/component-panel/use-type-name";
import { SetCellsDialog } from "@/features/components/set-cells-dialog";
import type { DraftRow } from "@/features/drafts/draft";
import { componentPart, seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	editedSeries,
	extendedFloat,
	fallbackOf,
	matchAxis,
	readValue,
	type SeriesAddress,
	type SeriesCells,
	seriesAt,
} from "@/features/drafts/series-draft";
import { createIdOf } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { invalidCells, seriesKept } from "@/features/drafts/utils";
import { axisStep } from "@/features/networks/time-axis/timesteps";
import { shortId } from "@/features/runs/utils";
import { cellText } from "@/features/series/cell-edits";
import { SeriesChart } from "@/features/series/series-chart";
import {
	type BadCell,
	SeriesProblems,
} from "@/features/series/series-problems";
import {
	type SeriesStatistics,
	seriesQueryOptions,
	seriesStatistics,
} from "@/features/series/series-read";
import {
	SeriesValueEditor,
	type SeriesValueRow,
} from "@/features/series/series-value-editor";
import { SeriesValueEditingContext } from "@/features/series/use-series-value-editing";
import {
	type SeriesWrites,
	useSeriesWrites,
} from "@/features/series/use-series-writes";
import { problemOf } from "@/lib/errors";
import { shownNumber } from "@/lib/format-number";
import { unguardFormula } from "@/lib/formula-guard";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, CircleAlertIcon, Download } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

export interface SeriesPanelProps {
	project: string;
	network: string;
	// The version the grid shows, which the panel reads at.
	version: string;
	// Set on an earlier version, which edits nothing.
	earlier: boolean;
	description: ComponentTypeDescription;
	field: FieldDescription;
	row: DraftRow;
	// The series' length at `version`; undefined for a series only the draft holds.
	savedSteps: number | undefined;
	// The time axis at `version`, which a series only the draft holds runs along;
	// undefined while it is read.
	timesteps: readonly string[] | undefined;
	// Why the time axis at `version` could not be read.
	axisError?: unknown;
	onAxisRetry?: () => void;
	// While a save lands, until the version it wrote is read.
	landing?: boolean;
	// Why the page's own read failed; the panel shows it rather than values the page no
	// longer stands behind.
	pageError?: unknown;
	onPageRetry?: () => void;
	// The solve that wrote an output; undefined while it is read, null when unknown.
	runId?: string | null;
	headingId: string;
	onClose: () => void;
}

const NO_LABELS: readonly string[] = [];

// About six rows of values under their header.
const MIN_GRID_HEIGHT = 240;
// The gap above the grid and the body's padding.
const BODY_SPACING = 40;

function hourly(labels: readonly string[]) {
	const step = axisStep(labels);
	return step?.every === "1" && step.unit === "hours";
}

const asNumber = (value: ExtendedFloat | undefined) =>
	value === undefined ? Number.NaN : Number(value);

export function SeriesPanel({
	project,
	network,
	version,
	earlier,
	description,
	field,
	row,
	savedSteps,
	timesteps,
	axisError,
	onAxisRetry,
	landing = false,
	pageError,
	onPageRetry,
	runId,
	headingId,
	onClose,
}: SeriesPanelProps) {
	const { t, i18n } = useLingui();
	const output = field.is_output;
	const readOnly = earlier || output;
	const component = row.key;
	const typeName = useTypeName(
		description.url_token,
		description.component_type,
	);
	const read = useQuery({
		...seriesQueryOptions({
			project,
			network,
			type: description.url_token,
			attribute: field.name,
			component,
			version,
			steps: savedSteps ?? 0,
			output,
		}),
		enabled: savedSteps !== undefined,
	});
	const record = useDraftRecord(project, network, !readOnly);
	const address = useMemo(
		(): SeriesAddress => ({
			type: description.url_token,
			attribute: field.name,
			component,
		}),
		[description.url_token, field.name, component],
	);
	const part = seriesPart(record);
	const draft = useMemo(() => {
		const cells = seriesAt(part?.changes, address);
		const values = seriesAt(part?.values, address);
		return part === undefined || (cells === undefined && values === undefined)
			? undefined
			: { cells, values, base: part.baseVersion, axis: part.baseAxis };
	}, [part, address]);
	const number = useVersionNumber(
		project,
		network,
		readOnly ? version : undefined,
	);
	const saved = read.data?.values;
	const fallback = fallbackOf(field, (row.saved ?? row.body)[field.name]);
	const labels =
		read.data?.timesteps ?? (savedSteps === undefined ? timesteps : undefined);
	// A draft's edits are by position: they hold only on the version they were made on,
	// and never on an axis known to differ.
	const base = part?.baseVersion ?? record?.baseVersion;
	const axisChanged =
		labels !== undefined &&
		part?.baseAxis !== undefined &&
		matchAxis(part.baseAxis, axisFingerprint(labels)) === "changed";
	const compatible =
		labels !== undefined &&
		(base === undefined || base === version) &&
		!axisChanged;
	const applies = draft !== undefined && compatible;
	const kept = seriesKept(
		componentPart(record),
		description.url_token,
		component,
	);
	const writable = !readOnly && compatible && kept;
	const stale = draft !== undefined && savedSteps === undefined && !applies;
	const shown = useMemo(() => {
		if (labels === undefined) return undefined;
		if (draft === undefined || !applies) return saved ?? [];
		const under =
			draft.values === undefined
				? saved
				: Array.from(draft.values, extendedFloat);
		return editedSeries(
			under,
			under?.length ?? labels.length,
			fallback,
			draft.cells ?? {},
		);
	}, [labels, draft, applies, saved, fallback]);
	const statistics = useMemo(
		() => (shown === undefined ? undefined : seriesStatistics(shown)),
		[shown],
	);
	const chartSeries = useMemo(
		() => [
			{
				label: field.name,
				...(saved !== undefined && {
					saved: Float64Array.from(saved, asNumber),
				}),
				...(shown !== undefined &&
					shown !== saved && {
						draft: { values: Float64Array.from(shown, asNumber) },
					}),
			},
		],
		[field.name, saved, shown],
	);

	const writes = useSeriesWrites({
		project,
		network,
		baseVersion: version,
		address,
		labels: labels ?? timesteps ?? NO_LABELS,
		createId: createIdOf(record, description.url_token, component),
	});
	const cells = applies ? draft?.cells : undefined;
	const bad = useMemo(
		(): BadCell[] =>
			Object.entries(cells ?? {})
				.filter(([, text]) => readValue(text) === undefined)
				.map(([index, text]) => ({ index: Number(index), text })),
		[cells],
	);
	const elsewhere = readOnly
		? 0
		: Math.max(0, invalidCells(record) - bad.length);

	const unitPart = field.unit === null ? [] : [field.unit];
	const steps = shown?.length ?? savedSteps ?? timesteps?.length ?? 0;
	const axisLabels = labels ?? timesteps;
	const isHourly = useMemo(
		() => axisLabels !== undefined && hourly(axisLabels),
		[axisLabels],
	);
	const lengthText = isHourly
		? plural(steps, { one: "# hourly step", other: "# hourly steps" })
		: plural(steps, { one: "# step", other: "# steps" });
	const versionText =
		number === undefined ? undefined : t`Version ${i18n.number(number)}`;
	const outputText =
		runId == null
			? undefined
			: number === undefined
				? t`Output of run ${shortId(runId)}`
				: t`Output of run ${shortId(runId)}, version ${i18n.number(number)}`;
	const subtitle = [
		field.name,
		...unitPart,
		...(output
			? outputText === undefined
				? []
				: [outputText]
			: earlier
				? versionText === undefined
					? []
					: [versionText]
				: [lengthText]),
	].join(" · ");

	const failure = landing
		? undefined
		: pageError !== undefined
			? { error: pageError, retry: () => onPageRetry?.() }
			: read.isError
				? { error: read.error, retry: () => void read.refetch() }
				: savedSteps === undefined && axisError !== undefined
					? { error: axisError, retry: () => onAxisRetry?.() }
					: undefined;
	const loading =
		landing ||
		shown === undefined ||
		statistics === undefined ||
		labels === undefined ||
		(output && runId === undefined);

	return (
		<>
			<PanelHeader
				glyph={description.display.glyph}
				title={row.body.name}
				subtitle={subtitle}
				tag={readOnly && <Badge variant="outline">{t`Read-only`}</Badge>}
				typeName={typeName}
				headingId={headingId}
				onClose={onClose}
			/>
			<span role="status" className="sr-only">
				{failure === undefined && loading ? t`Reading the series…` : ""}
			</span>
			<div className="flex min-h-0 flex-1 flex-col">
				{failure !== undefined ? (
					<div className="px-4 py-3.5">
						<SeriesPanelFailed error={failure.error} onRetry={failure.retry} />
					</div>
				) : loading ? (
					<SeriesPanelLoading />
				) : stale ? (
					<div className="flex flex-col items-start gap-2 px-4 py-3.5 text-sm">
						<p className="text-foreground-secondary">
							{axisChanged
								? t`Your draft holds this series on another time axis. Re-apply the draft to see it.`
								: t`Your draft holds this series on another version. Re-apply the draft to see it.`}
						</p>
						<Button
							variant="outline"
							size="sm"
							onClick={() =>
								useReapplyDraft.getState().open({ project, name: network })
							}
						>
							{t`Re-apply…`}
						</Button>
					</div>
				) : (
					<SeriesPanelBody
						title={t`${field.name} of ${row.body.name}`}
						component={row.body.name}
						field={field}
						labels={labels}
						values={shown}
						cells={cells}
						saved={saved}
						replacement={applies ? draft?.values : undefined}
						fallback={fallback}
						bad={bad}
						elsewhere={elsewhere}
						writes={writable ? writes : undefined}
						statistics={statistics}
						chartSeries={chartSeries}
						fileName={`${component}-${field.name}`}
						readOnly={readOnly}
						earlier={earlier}
					/>
				)}
			</div>
		</>
	);
}

function SeriesPanelBody({
	title,
	component,
	field,
	labels,
	values,
	cells,
	saved,
	replacement,
	fallback,
	bad,
	elsewhere,
	writes,
	statistics,
	chartSeries,
	fileName,
	readOnly,
	earlier,
}: {
	title: string;
	component: string;
	field: FieldDescription;
	labels: readonly string[];
	values: readonly (ExtendedFloat | undefined)[];
	cells: SeriesCells | undefined;
	saved: readonly ExtendedFloat[] | undefined;
	replacement: Float64Array | undefined;
	fallback: ExtendedFloat | undefined;
	bad: readonly BadCell[];
	elsewhere: number;
	// Absent where the series is read-only.
	writes: SeriesWrites | undefined;
	statistics: SeriesStatistics;
	chartSeries: Parameters<typeof SeriesChart>[0]["series"];
	fileName: string;
	readOnly: boolean;
	earlier: boolean;
}) {
	const { t } = useLingui();
	const grid = useRef<DataGridHandle>(null);
	const [goTo, setGoTo] = useState<{ rowId: string; colId: string }>();
	const viewport = useRef<HTMLDivElement>(null);
	const above = useRef<HTMLDivElement>(null);
	const [gridHeight, setGridHeight] = useState(MIN_GRID_HEIGHT);
	// The grid fills what the statistics and chart leave, and keeps a usable height in a
	// short panel, which then scrolls.
	useLayoutEffect(() => {
		const view = viewport.current;
		const top = above.current;
		if (view === null || top === null) return;
		const updateGridHeight = () =>
			setGridHeight(
				Math.max(
					MIN_GRID_HEIGHT,
					view.clientHeight - top.offsetHeight - BODY_SPACING,
				),
			);
		updateGridHeight();
		const watch = new ResizeObserver(updateGridHeight);
		watch.observe(view);
		watch.observe(top);
		return () => watch.disconnect();
	}, []);
	return (
		<>
			<ScrollArea viewportRef={viewport} className="min-h-0 flex-1">
				<div className="flex flex-col gap-3 px-4 py-3.5">
					<div ref={above} className="flex flex-col gap-3">
						{writes !== undefined && (
							<SeriesProblems
								component={component}
								cells={bad}
								labels={labels}
								elsewhere={elsewhere}
								onGoTo={({ index }) =>
									setGoTo({ rowId: String(index), colId: VALUE })
								}
							/>
						)}
						<SeriesPanelStatistics statistics={statistics} />
						<SeriesChart
							title={title}
							unit={field.unit}
							labels={labels}
							series={chartSeries}
							height={200}
							onWindowChange={(window) =>
								grid.current?.scrollToRow(String(window?.offset ?? 0))
							}
						/>
					</div>
					<div style={{ height: gridHeight }} className="flex flex-col">
						<SeriesPanelValues
							ref={grid}
							field={field}
							labels={labels}
							values={values}
							cells={cells}
							saved={saved}
							replacement={replacement}
							fallback={fallback}
							writes={writes}
							focusCell={goTo}
							onFocusCellUsed={() => setGoTo(undefined)}
						/>
					</div>
				</div>
			</ScrollArea>
			<div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-3">
				{readOnly && (
					<span className="text-foreground-secondary text-sm">
						{earlier
							? t`An earlier version is read-only.`
							: t`An output is read-only.`}
					</span>
				)}
				<span className={cn(readOnly && "ms-auto")}>
					<DropdownMenu>
						<DropdownMenuTrigger
							render={<Button variant="outline" size="sm" />}
						>
							<Download />
							{t`Download`}
							<ChevronDown className="text-muted-foreground" />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem
								onClick={() =>
									grid.current?.exportCsv({ fileName, allColumns: true })
								}
							>
								{t`CSV`}
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</span>
			</div>
		</>
	);
}

export function SeriesPanelStatistics({
	statistics,
}: {
	statistics: SeriesStatistics;
}) {
	const { t, i18n } = useLingui();
	const figure = (value: number | undefined) =>
		value === undefined ? "—" : shownNumber(i18n, value);
	const tiles: [string, string][] = [
		[t`Length`, i18n.number(statistics.length)],
		[t`Min`, figure(statistics.min)],
		[t`Max`, figure(statistics.max)],
		[t`Mean`, figure(statistics.mean)],
		[t`NaN`, i18n.number(statistics.nan)],
		[t`±Infinity`, i18n.number(statistics.infinite)],
	];
	return (
		<dl className="m-0 grid shrink-0 grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border">
			{tiles.map(([term, shown]) => (
				<div key={term} className="flex flex-col gap-px bg-card px-3 py-1.5">
					<dt className="text-foreground-secondary text-xs">{term}</dt>
					<dd className="m-0 text-sm tabular-nums">{shown}</dd>
				</div>
			))}
		</dl>
	);
}

const VALUE = "value";

const NO_CELLS: SeriesCells = {};

export function SeriesPanelValues({
	field,
	labels,
	values,
	cells = NO_CELLS,
	saved,
	replacement,
	fallback,
	writes,
	focusCell,
	onFocusCellUsed,
	ref,
}: {
	field: FieldDescription;
	labels: readonly string[];
	values: readonly (ExtendedFloat | undefined)[];
	// The draft's typed cells, by timestep index.
	cells?: SeriesCells;
	saved?: readonly ExtendedFloat[];
	// The whole series the draft puts in place of the saved one, under its typed cells.
	replacement?: Float64Array;
	// What Clear writes: the static value.
	fallback?: ExtendedFloat;
	// Absent where the series is read-only.
	writes?: SeriesWrites;
	focusCell?: { rowId: string; colId: string };
	onFocusCellUsed?: () => void;
	ref?: Ref<DataGridHandle>;
}) {
	const { t, i18n } = useLingui();
	const rows = useMemo(
		() =>
			values.map((value, index): SeriesValueRow => {
				const typed = cells[String(index)];
				return {
					id: String(index),
					label: labels[index] ?? "",
					value,
					text: typed ?? (value === undefined ? "" : String(value)),
					state:
						typed === undefined
							? "held"
							: readValue(typed) === undefined
								? "invalid"
								: "edited",
				};
			}),
		[labels, values, cells],
	);
	// Opened with the rows and writes it is to write through.
	const [setting, setSetting] = useState<{
		ids: string[];
		fill: (ids: readonly string[], text: string) => void;
	}>();
	const editable = writes !== undefined;
	// Each write compares with the rows of the version and axis it is bound to, which an
	// editor or a dialog keeps from its opening.
	const editing = useMemo(() => {
		if (writes === undefined) return undefined;
		const write = (typed: Readonly<Record<string, string>>) => {
			const changed: Record<string, string> = {};
			const unless: Record<string, { text: string; under: string }> = {};
			for (const [id, text] of Object.entries(typed)) {
				const next = cellText(text);
				const at = rows[Number(id)];
				if (at === undefined) continue;
				if (at.text !== next) changed[id] = next;
				else {
					const savedValue = saved?.[Number(id)] ?? fallback;
					unless[id] = {
						text: next,
						under: savedValue === undefined ? "" : String(savedValue),
					};
				}
			}
			return writes.write(changed, unless);
		};
		const steps = (range: CellRange) =>
			range.colIds.includes(VALUE) ? range.rowIds : [];
		const fill = (ids: readonly string[], text: string) =>
			write(Object.fromEntries(ids.map((id) => [id, text])));
		return {
			attribute: field.name,
			rows,
			write,
			retry: writes.retry,
			set: (range: CellRange, text: string) => fill(steps(range), text),
			steps,
			fill,
			reverted: (range: CellRange) => steps(range).filter(reverts),
			revert: (ids: readonly string[]) =>
				writes.revert(
					ids,
					Object.fromEntries(
						ids.flatMap((id) => {
							const value = saved?.[Number(id)];
							return value === undefined ? [] : [[id, value]];
						}),
					),
				),
		};
		function reverts(id: string): boolean {
			const index = Number(id);
			const savedValue = saved?.[index];
			const under =
				replacement === undefined || index >= replacement.length
					? savedValue
					: extendedFloat(replacement[index] ?? Number.NaN);
			return (
				Object.hasOwn(cells, id) ||
				(savedValue !== undefined &&
					!Object.is(Number(under), Number(savedValue)))
			);
		}
	}, [writes, field.name, rows, cells, replacement, saved, fallback]);
	const columns = useMemo(
		(): DataGridColumn<SeriesValueRow>[] => [
			{
				colId: "timestep",
				headerName: t`timestep`,
				exportHeader: "timestep",
				valueGetter: ({ data }) => data?.label,
				cellClass: "text-foreground-secondary",
				sortable: false,
				filter: false,
				flex: 1,
			},
			{
				colId: VALUE,
				headerName: field.name,
				exportHeader:
					field.unit === null ? field.name : `${field.name} [${field.unit}]`,
				valueGetter: ({ data }) =>
					data?.state === "invalid" ? data.text : data?.value,
				valueFormatter: ({ value, data }) =>
					data?.state === "invalid"
						? data.text
						: typeof value === "number"
							? shownNumber(i18n, value)
							: typeof value === "string"
								? value === "NaN"
									? value
									: shownNumber(i18n, Number(value))
								: "",
				cellRenderer: SeriesPanelValueCell,
				exportValue: (row) =>
					row.state === "invalid"
						? row.text
						: row.value === undefined
							? null
							: Number(row.value),
				cellClass: (row) =>
					row?.state === "edited"
						? "bg-warning/15"
						: row?.state === "invalid"
							? "bg-destructive/7 text-destructive"
							: undefined,
				numeric: true,
				sortable: false,
				filter: false,
				flex: 1,
				...(editable && { editable: true, editor: SeriesValueEditor }),
			},
		],
		[field.name, field.unit, t, i18n, editable],
	);
	const clearText = fallback === undefined ? undefined : String(fallback);
	const menu =
		editing &&
		((own: DataGridOwnMenuItems, range: CellRange | undefined) => {
			const reverted = range === undefined ? [] : editing.reverted(range);
			const steps = range === undefined ? 0 : editing.steps(range).length;
			const set: DataGridMenuItem = {
				label: t`Set selected cells…`,
				disabled: steps === 0,
				onSelect: () =>
					range &&
					setSetting({ ids: editing.steps(range), fill: editing.fill }),
			};
			return [
				[
					own.copy,
					own.paste && {
						...own.paste,
						disabled: own.paste.disabled || steps === 0,
					},
					set,
					own.fillDown && {
						...own.fillDown,
						disabled: own.fillDown.disabled || steps < 2,
					},
				].filter((item) => item !== undefined),
				[
					...(own.clear === undefined
						? []
						: [
								{
									...own.clear,
									label: t`Clear to the static value`,
									disabled:
										own.clear.disabled ||
										clearText === undefined ||
										steps === 0,
								},
							]),
					...(reverted.length === 0
						? []
						: [
								{
									label: plural(reverted.length, {
										one: "Revert # cell",
										other: "Revert # cells",
									}),
									onSelect: () => editing.revert(reverted),
								},
							]),
				],
			];
		});
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<SeriesValueEditingContext value={editing}>
				<DataGrid<SeriesValueRow>
					ref={ref}
					aria-label={t`Values of ${field.name}`}
					look="sheet"
					compact
					columns={columns}
					rows={rows}
					rowId={rowIdOf}
					focusCell={focusCell}
					onFocusCellUsed={onFocusCellUsed}
					{...(editing && {
						cellRange: true,
						onCellRangeClear: (range: CellRange) => {
							if (clearText !== undefined)
								editing.fill(editing.steps(range), clearText);
						},
						onCellRangeFillDown: (range: CellRange) => {
							const [first, ...below] = editing.steps(range);
							const top =
								first === undefined ? undefined : editing.rows[Number(first)];
							if (top !== undefined) editing.fill(below, top.text);
						},
						onPaste: (pasted: PastedCell[], dropped: number) => {
							const taken = pasted.filter(({ colId }) => colId === VALUE);
							const { changed, landed } = editing.write(
								Object.fromEntries(
									taken.map(({ rowId, text }) => [rowId, unguardFormula(text)]),
								),
							);
							if (dropped > 0)
								toast.add({
									title: plural(taken.length, {
										one: "Pasted into # cell",
										other: "Pasted into # cells",
									}),
									description: plural(dropped, {
										one: "# pasted cell past the grid's edge left out.",
										other: "# pasted cells past the grid's edge left out.",
									}),
									type: "warning",
								});
							return {
								cells: taken.map(({ rowId, colId }) => ({ rowId, colId })),
								wrote: changed || landed,
							};
						},
						menu,
					})}
				/>
			</SeriesValueEditingContext>
			{editing && (
				<SetCellsDialog
					cells={setting?.ids.length}
					onClose={() => setSetting(undefined)}
					onSet={(text) => {
						if (setting !== undefined) setting.fill(setting.ids, text);
					}}
				/>
			)}
		</div>
	);
}

function SeriesPanelValueCell({
	data,
	valueFormatted,
}: DataGridCellProps<SeriesValueRow>) {
	const { t } = useLingui();
	if (data === undefined) return null;
	return (
		<>
			{data.state === "invalid" && (
				<span
					aria-hidden
					className="pointer-events-none absolute inset-y-0 start-0 w-0.5 bg-destructive"
				/>
			)}
			{valueFormatted}
			{data.state !== "held" && (
				<span className="sr-only">
					{data.state === "invalid" ? t`Not a number` : t`Edited in your draft`}
				</span>
			)}
		</>
	);
}

const rowIdOf = (row: SeriesValueRow) => row.id;

function SeriesPanelLoading() {
	return (
		<div aria-busy className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3.5">
			<Skeleton className="h-28 shrink-0 rounded-lg" />
			<Skeleton className="h-50 shrink-0 rounded-lg" />
			<Skeleton className="min-h-0 flex-1 rounded-lg" />
		</div>
	);
}

function SeriesPanelFailed({
	error,
	onRetry,
}: {
	error: unknown;
	onRetry: () => void;
}) {
	const { t } = useLingui();
	const detail = problemOf(error)?.detail;
	return (
		<div
			role="alert"
			className="flex items-start gap-2.5 rounded-lg border border-destructive/35 bg-destructive/5 px-3 py-2.5 text-sm"
		>
			<CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="font-semibold text-destructive">
					{t`Could not read the series.`}
				</span>
				{detail && <span className="text-foreground-secondary">{detail}</span>}
			</div>
			<Button variant="outline" size="sm" onClick={onRetry}>
				{t`Retry`}
			</Button>
		</div>
	);
}
