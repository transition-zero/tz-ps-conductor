import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, type LinkProps } from "@tanstack/react-router";
import type {
	ComponentTypeDescription,
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	type Ref,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ChartWindow } from "@/components/chart";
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
import { PopupContainer } from "@/components/popup-container";
import { SetCellsDialog } from "@/components/set-cells-dialog";
import { TooltipButton } from "@/components/tooltip-button";
import { PanelHeader } from "@/features/component-panel/panel-header";
import type { DraftRow } from "@/features/drafts/draft";
import {
	axisFingerprint,
	readValue,
	type SeriesCells,
} from "@/features/drafts/series-draft";
import { createBindingOf, createIdOf } from "@/features/drafts/store";
import { TakeOverButton } from "@/features/drafts/take-over-button";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { invalidCells } from "@/features/drafts/utils";
import { axisStep } from "@/features/networks/time-axis/timesteps";
import { useNetworkFileDrop } from "@/features/networks/use-network-file-drop";
import { trackGrid } from "@/features/product-tips/grid-usage";
import { track } from "@/features/product-tips/track";
import { shortId } from "@/features/runs/utils";
import {
	cellRefusal,
	cellText,
	reverts as revertsStep,
} from "@/features/series/cell-edits";
import { NARROW_FOOTER } from "@/features/series/constants";
import { CopySeriesDialog } from "@/features/series/copy-series-dialog";
import { LoadSeriesDialog } from "@/features/series/load-series-dialog";
import { removeSeriesFromDraft } from "@/features/series/remove-series";
import { RemoveSeriesDialog } from "@/features/series/remove-series-dialog";
import { SeriesChart } from "@/features/series/series-chart";
import { SeriesPanelStatistics } from "@/features/series/series-panel-statistics";
import {
	type BadCell,
	SeriesProblems,
} from "@/features/series/series-problems";
import type { SeriesStatistics } from "@/features/series/series-read";
import {
	SeriesValueEditor,
	type SeriesValueRow,
} from "@/features/series/series-value-editor";
import { useNarrow } from "@/features/series/use-narrow";
import { useSelectionShade } from "@/features/series/use-selection-shade";
import { SeriesValueEditingContext } from "@/features/series/use-series-value-editing";
import { useSeriesValues } from "@/features/series/use-series-values";
import {
	type SeriesWrites,
	type TypedVia,
	useSeriesWrites,
} from "@/features/series/use-series-writes";
import { seriesTable } from "@/features/series/utils";
import { seriesPageLink } from "@/features/shell/tab-links";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import {
	WindowDropKind,
	WindowDropLine,
	WindowDropNote,
	WindowDropTitle,
} from "@/features/shell/window-drop";
import { problemOf } from "@/lib/errors";
import { shownNumber } from "@/lib/format-number";
import { unguardFormula } from "@/lib/formula-guard";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button, buttonVariants } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ChevronDown,
	CircleAlertIcon,
	CopyIcon,
	Download,
	FileUpIcon,
	SquareArrowOutUpRightIcon,
	Trash2Icon,
} from "@/ui/icons";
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
	// While a save lands, until the version it wrote is read, or while the row waits for
	// a saved row of its name. It takes no writes meanwhile.
	landing?: boolean;
	// Why the page's own read failed; the panel shows it rather than values the page no
	// longer stands behind.
	pageError?: unknown;
	onPageRetry?: () => void;
	// The solve that wrote an output; undefined while it is read, null when unknown.
	runId?: string | null;
	headingId: string;
	onClose: () => void;
	onBack?: () => void;
}

export type SeriesField = Pick<FieldDescription, "name" | "unit">;

const NO_LABELS: readonly string[] = [];

// About six rows of values under their header.
const MIN_GRID_HEIGHT = 240;
// The gap above the grid and the body's padding.
const BODY_SPACING = 40;

function hourly(labels: readonly string[]) {
	const step = axisStep(labels);
	return step?.every === "1" && step.unit === "hours";
}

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
	onBack,
}: SeriesPanelProps) {
	const { t, i18n } = useLingui();
	const output = field.is_output;
	const readOnly = earlier || output;
	const reads = useDraftAccess() === "reader";
	const locked = readOnly || reads;
	const component = row.key;
	const {
		axisChanged,
		read,
		record,
		address,
		draft,
		saved,
		fallback,
		labels,
		compatible,
		applies,
		kept,
		shown,
		statistics,
		chartSeries,
	} = useSeriesValues({
		project,
		network,
		version,
		type: description.url_token,
		field,
		row,
		savedSteps,
		timesteps,
		readOnly,
		run: runId,
	});
	const number = useVersionNumber(
		project,
		network,
		readOnly ? version : undefined,
	);
	const writable = !locked && compatible && kept && !landing;
	const stale = draft !== undefined && savedSteps === undefined && !applies;

	const createId = createIdOf(record, description.url_token, component);
	const binding = createBindingOf(record, description.url_token, component);
	// The create the component had when the dialog opened: a load is bound to it, and the
	// dialog goes when another tab replaces it.
	const [loadBound, setLoadBound] = useState<{
		createId: string | null | undefined;
		version: string;
	}>();
	// A move to another version is left to the effect below, which says so; this close
	// would swallow it silently.
	const loadMoved = loadBound !== undefined && loadBound.version !== version;
	if (
		loadBound !== undefined &&
		!loadMoved &&
		(!writable || loadBound.createId !== binding)
	)
		setLoadBound(undefined);
	const [copyBound, setCopyBound] = useState<{
		createId: string | null | undefined;
	}>();
	if (copyBound !== undefined && (!writable || copyBound.createId !== binding))
		setCopyBound(undefined);
	// What the Remove confirmation was opened on: it goes, with a note, when the draft stops
	// being what it showed.
	const [removeBound, setRemoveBound] = useState<{
		createId: string | null | undefined;
	}>();
	const [dropped, setDropped] = useState<File>();
	const name = row.body.name;
	const networkFile = useNetworkFileDrop();
	useWindowDropHandler(
		!writable
			? undefined
			: {
					label: (
						<>
							<WindowDropTitle>
								{t`Drop to load into ${name} · ${field.name}`}
							</WindowDropTitle>
							<WindowDropLine>
								<WindowDropKind>{t`.csv`}</WindowDropKind>
								{t`opens Load CSV with the file`}
							</WindowDropLine>
							<WindowDropNote>
								{t`Close the panel to add rows to the table instead.`}
							</WindowDropNote>
						</>
					),
					accept: [".csv"],
					onDrop: (drop) => {
						const [only] = drop.files;
						if (
							drop.files.length > 1 &&
							drop.entries.every((entry) => !entry.isDirectory) &&
							drop.files.every((file) =>
								file.name.toLowerCase().endsWith(".csv"),
							)
						) {
							toast.add({
								title: t`Drop one .csv file at a time.`,
								type: "error",
							});
							return;
						}
						if (
							only === undefined ||
							drop.files.length !== 1 ||
							drop.entries.some((entry) => entry.isDirectory)
						) {
							networkFile.drop(drop);
							return;
						}
						setDropped(only);
						setLoadBound({ createId: binding, version });
					},
				},
	);
	const openLoad = () => {
		setDropped(undefined);
		setLoadBound({ createId: binding, version });
	};
	useEffect(() => {
		if (!loadMoved) return;
		setLoadBound(undefined);
		toast.add({
			title: t`The network moved to another version, so Load CSV was closed. Open it again.`,
			type: "warning",
		});
	}, [loadMoved, t]);
	useEffect(() => {
		if (
			removeBound !== undefined &&
			(!writable || removeBound.createId !== binding)
		) {
			setRemoveBound(undefined);
			// A tab that became a reader has been told editing moved.
			if (!reads)
				toast.add({
					title: t`The draft changed while the confirmation was open, so it was closed.`,
					type: "warning",
				});
		}
	}, [removeBound, writable, binding, reads, t]);
	const writes = useSeriesWrites({
		project,
		network,
		baseVersion: version,
		address,
		labels: labels ?? timesteps ?? NO_LABELS,
		createId,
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
	const steps = shown?.length ?? savedSteps ?? timesteps?.length;
	const axisLabels = labels ?? timesteps;
	const isHourly = useMemo(
		() => axisLabels !== undefined && hourly(axisLabels),
		[axisLabels],
	);
	const lengthText =
		steps === undefined
			? undefined
			: isHourly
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
				: []),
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
	const grid = useRef<DataGridHandle>(null);
	const fileName = `${component}-${field.name}`;
	const table = seriesTable(description.component_type, field.name);
	const download = () => {
		if (grid.current === null) return;
		grid.current.exportCsv({ fileName, allColumns: true });
		track("results_exported", { what: "series", table });
	};
	const bodyShown = failure === undefined && !loading && !stale;

	return (
		<>
			<PanelHeader
				glyph={description.display.glyph}
				title={row.body.name}
				subtitle={subtitle}
				subtitleEnd={lengthText}
				tag={locked && <Badge variant="outline">{t`Read-only`}</Badge>}
				headingId={headingId}
				onClose={onClose}
				onBack={onBack}
				actions={
					bodyShown && (
						<>
							<TooltipButton
								type="button"
								variant="ghost"
								size="icon-sm"
								label={t`Download CSV`}
								side="bottom"
								onClick={download}
							>
								<Download />
							</TooltipButton>
							{!locked && (
								<TooltipButton
									type="button"
									variant="ghost"
									size="icon-sm"
									label={t`Remove series`}
									side="bottom"
									disabled={!writable || writes === undefined}
									onClick={() => setRemoveBound({ createId: binding })}
								>
									<Trash2Icon />
								</TooltipButton>
							)}
						</>
					)
				}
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
							{reads
								? axisChanged
									? t`The draft holds this series on another time axis.`
									: t`The draft holds this series on another version.`
								: axisChanged
									? t`Your draft holds this series on another time axis. Move your changes to the latest version to see it.`
									: t`Your draft holds this series on another version. Move your changes to the latest version to see it.`}
						</p>
						{reads ? (
							<TakeOverButton
								project={project}
								name={network}
								from="series_panel"
								size="sm"
							/>
						) : (
							<Button
								variant="outline"
								size="sm"
								onClick={() =>
									useReapplyDraft.getState().open({ project, name: network })
								}
							>
								{t`Move changes…`}
							</Button>
						)}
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
						grid={grid}
						onDownload={download}
						readOnly={locked}
						earlier={earlier}
						onLoad={openLoad}
						onCopy={() => setCopyBound({ createId: binding })}
						unavailable={
							!locked && !writable
								? kept
									? t`Changes are off: the draft rests on another version or time axis. Save or discard the draft first.`
									: t`Changes are off: the draft deletes this component.`
								: undefined
						}
						editor={seriesPageLink(
							project,
							network,
							earlier ? version : null,
							description.url_token,
							{
								attribute: field.name,
								name: row.body.name,
								component: row.body.name,
							},
						)}
					/>
				)}
			</div>
			{writable && labels !== undefined && (
				<LoadSeriesDialog
					open={loadBound !== undefined && !loadMoved}
					onOpenChange={(open) =>
						setLoadBound(open ? { createId: binding, version } : undefined)
					}
					project={project}
					network={network}
					version={version}
					address={address}
					createId={loadBound === undefined ? null : loadBound.createId}
					unit={field.unit}
					timesteps={labels}
					held={shown?.length}
					fallback={fallback}
					file={dropped}
				/>
			)}
			{writable && labels !== undefined && (
				<CopySeriesDialog
					open={copyBound !== undefined}
					onOpenChange={(open) =>
						setCopyBound(open ? { createId: binding } : undefined)
					}
					project={project}
					network={network}
					version={version}
					address={address}
					componentName={name}
					unit={field.unit}
					timesteps={labels}
					createId={copyBound === undefined ? null : copyBound.createId}
				/>
			)}
			{!locked && (
				<RemoveSeriesDialog
					open={removeBound !== undefined}
					onOpenChange={(open) =>
						setRemoveBound(open ? { createId: binding } : undefined)
					}
					attribute={field.name}
					component={name}
					leavesUnset={savedSteps !== undefined}
					backTo={
						fallback === undefined
							? undefined
							: shownNumber(i18n, Number(fallback))
					}
					onRemove={async () => {
						const outcome = await removeSeriesFromDraft(
							project,
							network,
							version,
							address,
							savedSteps !== undefined,
							removeBound === undefined ? null : removeBound.createId,
							labels === undefined ? undefined : axisFingerprint(labels),
						);
						if (outcome === "stored") track("series_removed", { count: 1 });
						else if (outcome === "changed")
							toast.add({
								title: t`The series was not removed: the draft changed while it waited.`,
								type: "error",
							});
						else if (outcome === "refused")
							toast.add({
								title: t`The series was not removed: it was not saved to your draft.`,
								type: "error",
							});
						return outcome;
					}}
				/>
			)}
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
	grid,
	onDownload,
	readOnly,
	earlier,
	onLoad,
	onCopy,
	editor,
	unavailable,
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
	grid: RefObject<DataGridHandle | null>;
	onDownload: () => void;
	readOnly: boolean;
	earlier: boolean;
	onLoad: () => void;
	onCopy: () => void;
	// The full page for this attribute, filtered to the component.
	editor: LinkProps;
	// Why changes are off, where they are.
	unavailable: string | undefined;
}) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const footer = useRef<HTMLDivElement>(null);
	const narrow = useNarrow(footer, NARROW_FOOTER);
	return (
		<>
			<SeriesPanelContent
				title={title}
				field={field}
				labels={labels}
				values={values}
				statistics={statistics}
				chartSeries={chartSeries}
				grid={grid}
				narrow={narrow}
				cells={cells}
				saved={saved}
				replacement={replacement}
				fallback={fallback}
				writes={writes}
				problems={
					writes === undefined
						? undefined
						: (goTo) => (
								<SeriesProblems
									component={component}
									cells={bad}
									labels={labels}
									elsewhere={elsewhere}
									onGoTo={({ index }) => goTo(index)}
								/>
							)
				}
			/>
			<div
				ref={footer}
				className="flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-3"
			>
				{readOnly && (
					<span className="text-foreground-secondary text-sm">
						{earlier
							? t`An earlier version is read-only.`
							: field.is_output
								? t`An output is read-only.`
								: t`Another tab is editing this draft.`}
					</span>
				)}
				{unavailable !== undefined && (
					<span
						role="status"
						className="basis-full text-foreground-secondary text-sm"
					>
						{unavailable}
					</span>
				)}
				{!readOnly && (
					<div className="flex">
						<Button
							variant="outline"
							size="sm"
							className="rounded-e-none"
							disabled={writes === undefined}
							onClick={onLoad}
						>
							<FileUpIcon />
							{t`Load CSV`}
						</Button>
						<DropdownMenu>
							<DropdownMenuTrigger
								render={
									<Button
										variant="outline"
										size="icon-sm"
										className="rounded-s-none border-s-0"
										aria-label={t`More ways to load or save`}
									/>
								}
							>
								<ChevronDown />
							</DropdownMenuTrigger>
							<DropdownMenuContent
								container={container}
								align="start"
								className="w-max"
							>
								{narrow && (
									<DropdownMenuItem
										disabled={writes === undefined}
										onClick={onCopy}
									>
										<CopyIcon />
										{t`Copy from…`}
									</DropdownMenuItem>
								)}
								<DropdownMenuItem onClick={onDownload}>
									<Download />
									{t`Download CSV`}
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				)}
				{!readOnly && !narrow && (
					<Button
						variant="outline"
						size="sm"
						disabled={writes === undefined}
						onClick={onCopy}
					>
						<CopyIcon />
						{t`Copy from…`}
					</Button>
				)}
				<Link
					{...editor}
					className={cn(
						buttonVariants({ variant: "outline", size: "sm" }),
						"ms-auto",
					)}
				>
					{t`Open`}
					<SquareArrowOutUpRightIcon />
				</Link>
			</div>
		</>
	);
}

export interface SeriesPanelContentProps {
	title: string;
	field: SeriesField;
	labels: readonly string[];
	values: readonly (ExtendedFloat | undefined)[];
	statistics: SeriesStatistics;
	chartSeries: Parameters<typeof SeriesChart>[0]["series"];
	grid: RefObject<DataGridHandle | null>;
	narrow: boolean;
	cells?: SeriesCells;
	saved?: readonly ExtendedFloat[];
	replacement?: Float64Array;
	fallback?: ExtendedFloat;
	// Absent where the series is read-only.
	writes?: SeriesWrites;
	// Drawn above the statistics, with a way to focus a step's value.
	problems?: (goTo: (index: number) => void) => ReactNode;
}

export function SeriesPanelContent({
	title,
	field,
	labels,
	values,
	statistics,
	chartSeries,
	grid,
	narrow,
	cells,
	saved,
	replacement,
	fallback,
	writes,
	problems,
}: SeriesPanelContentProps) {
	const editable = writes !== undefined;
	// Before the grid takes columns without editors, which an open editor would outlive.
	useLayoutEffect(() => {
		if (!editable) grid.current?.cancelEdit();
	}, [editable, grid]);
	const [goTo, setGoTo] = useState<{ rowId: string; colId: string }>();
	// The first step of the bucket under the pointer, the one its readout dates.
	const [hovered, setHovered] = useState<number | null>(null);
	const hover = useCallback((from: number | null) => setHovered(from), []);
	useEffect(() => {
		if (hovered !== null) grid.current?.scrollToRow(String(hovered));
	}, [hovered, grid]);
	const [timeWindow, setTimeWindow] = useState<ChartWindow | null>(null);
	const { shade, onCellRangeChange } = useSelectionShade(
		timeWindow?.offset ?? 0,
		timeWindow ? timeWindow.offset + timeWindow.length : labels.length,
	);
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
		<ScrollArea viewportRef={viewport} className="min-h-0 flex-1">
			<div className="flex flex-col gap-3 px-4 py-3.5">
				<div ref={above} className="flex flex-col gap-3">
					{problems?.((index) =>
						setGoTo({ rowId: String(index), colId: VALUE }),
					)}
					<SeriesPanelStatistics statistics={statistics} narrow={narrow} />
					<SeriesChart
						title={title}
						unit={field.unit}
						labels={labels}
						series={chartSeries}
						height={200}
						compactReadout
						onWindowChange={(window) => {
							setTimeWindow(window);
							grid.current?.scrollToRow(String(window?.offset ?? 0));
						}}
						onHover={hover}
						shade={shade}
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
						hovered={hovered}
						onCellRangeChange={onCellRangeChange}
					/>
				</div>
			</div>
		</ScrollArea>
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
	hovered = null,
	onCellRangeChange,
	ref,
}: {
	field: SeriesField;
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
	hovered?: number | null;
	onCellRangeChange?: (range: CellRange | undefined) => void;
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
		// The attribute it opened on, as the steps it writes are.
		attribute: string;
	}>();
	const setCells = useMemo(
		() =>
			setting === undefined
				? undefined
				: {
						cells: setting.ids.length,
						column: {
							kind: "number" as const,
							label: setting.attribute,
							check: cellRefusal,
						},
					},
		[setting],
	);
	const editable = writes !== undefined;
	if (!editable && setting !== undefined) setSetting(undefined);
	// Each write compares with the rows of the version and axis it is bound to, which an
	// editor or a dialog keeps from its opening.
	const editing = useMemo(() => {
		if (writes === undefined) return undefined;
		const write = (
			typed: Readonly<Record<string, string>>,
			via: TypedVia = "cell",
		) => {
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
			return writes.write(changed, unless, via);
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
			return revertsStep(Number(id), cells, saved, replacement);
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
	const rowClasses = useMemo(
		() => ({
			"bg-brand-soft!": (row: SeriesValueRow) => Number(row.id) === hovered,
		}),
		[hovered],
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
					setSetting({
						ids: editing.steps(range),
						fill: editing.fill,
						attribute: field.name,
					}),
			};
			return [
				[
					own.copy,
					own.copyWithHeaders,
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
					onUsage={trackGrid("series")}
					ref={ref}
					aria-label={t`Values of ${field.name}`}
					look="sheet"
					compact
					columns={columns}
					rows={rows}
					rowId={rowIdOf}
					rowClasses={rowClasses}
					focusCell={focusCell}
					onFocusCellUsed={onFocusCellUsed}
					cellRange
					onCellRangeChange={onCellRangeChange}
					{...(editing && {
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
								"paste",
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
					target={setCells}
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

export function SeriesPanelLoading() {
	return (
		<div aria-busy className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3.5">
			<Skeleton className="h-28 shrink-0 rounded-lg" />
			<Skeleton className="h-50 shrink-0 rounded-lg" />
			<Skeleton className="min-h-0 flex-1 rounded-lg" />
		</div>
	);
}

export function SeriesPanelFailed({
	title,
	error,
	onRetry,
}: {
	title?: string;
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
					{title ?? t`Could not read the series.`}
				</span>
				{detail && <span className="text-foreground-secondary">{detail}</span>}
			</div>
			<Button variant="outline" size="sm" onClick={onRetry}>
				{t`Try again`}
			</Button>
		</div>
	);
}
