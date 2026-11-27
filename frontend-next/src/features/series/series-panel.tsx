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
	DataGrid,
	type DataGridColumn,
	type DataGridHandle,
} from "@/components/data-grid";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { useTypeName } from "@/features/component-panel/use-type-name";
import type { DraftRow } from "@/features/drafts/draft";
import { seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	editedSeries,
	extendedFloat,
	fallbackOf,
	matchAxis,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { axisStep } from "@/features/networks/time-axis/timesteps";
import { shortId } from "@/features/runs/utils";
import { SeriesChart } from "@/features/series/series-chart";
import {
	type SeriesStatistics,
	seriesQueryOptions,
	seriesStatistics,
} from "@/features/series/series-read";
import { problemOf } from "@/lib/errors";
import { shownNumber } from "@/lib/format-number";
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

interface ValueRow {
	id: string;
	label: string;
	value: ExtendedFloat | undefined;
}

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
	const draft = useMemo(() => {
		const part = seriesPart(record);
		const at: SeriesAddress = {
			type: description.url_token,
			attribute: field.name,
			component,
		};
		const cells = seriesAt(part?.changes, at);
		const values = seriesAt(part?.values, at);
		return part === undefined || (cells === undefined && values === undefined)
			? undefined
			: { cells, values, base: part.baseVersion, axis: part.baseAxis };
	}, [record, description.url_token, field.name, component]);
	const number = useVersionNumber(
		project,
		network,
		readOnly ? version : undefined,
	);
	const saved = read.data?.values;
	const labels =
		read.data?.timesteps ?? (savedSteps === undefined ? timesteps : undefined);
	// A draft's edits are by position, so they hold only on the axis they were made on.
	const applies = useMemo(
		() =>
			draft !== undefined &&
			labels !== undefined &&
			(draft.base === version ||
				matchAxis(draft.axis, axisFingerprint(labels)) === "same"),
		[draft, labels, version],
	);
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
			fallbackOf(field, (row.saved ?? row.body)[field.name]),
			draft.cells ?? {},
		);
	}, [labels, draft, applies, saved, field, row]);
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
							{t`Your draft holds this series on another time axis. Re-apply the draft to see it.`}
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
						field={field}
						labels={labels}
						values={shown}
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
	field,
	labels,
	values,
	statistics,
	chartSeries,
	fileName,
	readOnly,
	earlier,
}: {
	title: string;
	field: FieldDescription;
	labels: readonly string[];
	values: readonly (ExtendedFloat | undefined)[];
	statistics: SeriesStatistics;
	chartSeries: Parameters<typeof SeriesChart>[0]["series"];
	fileName: string;
	readOnly: boolean;
	earlier: boolean;
}) {
	const { t } = useLingui();
	const grid = useRef<DataGridHandle>(null);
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

export function SeriesPanelValues({
	field,
	labels,
	values,
	ref,
}: {
	field: FieldDescription;
	labels: readonly string[];
	values: readonly (ExtendedFloat | undefined)[];
	ref?: Ref<DataGridHandle>;
}) {
	const { t, i18n } = useLingui();
	const rows = useMemo(
		() =>
			values.map(
				(value, index): ValueRow => ({
					id: String(index),
					label: labels[index] ?? "",
					value,
				}),
			),
		[labels, values],
	);
	const columns = useMemo(
		(): DataGridColumn<ValueRow>[] => [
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
				colId: "value",
				headerName: field.name,
				exportHeader:
					field.unit === null ? field.name : `${field.name} [${field.unit}]`,
				valueGetter: ({ data }) => data?.value,
				valueFormatter: ({ value }) =>
					typeof value === "number"
						? shownNumber(i18n, value)
						: typeof value === "string"
							? value === "NaN"
								? value
								: shownNumber(i18n, Number(value))
							: "",
				exportValue: (row) =>
					row.value === undefined ? null : Number(row.value),
				numeric: true,
				sortable: false,
				filter: false,
				flex: 1,
			},
		],
		[field.name, field.unit, t, i18n],
	);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<DataGrid<ValueRow>
				ref={ref}
				aria-label={t`Values of ${field.name}`}
				look="sheet"
				compact
				columns={columns}
				rows={rows}
				rowId={rowIdOf}
			/>
		</div>
	);
}

const rowIdOf = (row: ValueRow) => row.id;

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
