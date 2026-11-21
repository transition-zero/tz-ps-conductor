import {
	CopyIcon,
	DotsThreeIcon,
	DownloadSimpleIcon,
	EqualsIcon,
	TableIcon,
	TrashIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSeriesItem } from "@tz-ps-conductor/sdk/generated/model/networkSeriesItem";
import {
	getGetNetworkQueryOptions,
	useDeleteNetworkSeriesItem,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { cn } from "cn";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
	editSeriesDraft,
	useSeriesDraft,
} from "#/features/components/draft/store";
import { displayValue } from "#/features/components/format-value";
import { SetCellsDialog } from "#/features/components/grid/set-cells-dialog";
import { SaveDraftDialog } from "#/features/components/save/save-draft-dialog";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { timestepLabel } from "#/features/networks/timesteps";
import { track } from "#/features/product-tips/track";
import { LineChart } from "#/lib/chart/line-chart";
import {
	type CellRange,
	cellsOf,
	DataGrid,
	type DataGridColumn,
	type DataGridHandle,
	type GridCell,
} from "#/lib/data-grid";
import { degreesOf, displayUnit, inDegrees } from "#/lib/display-unit";
import { plural } from "#/lib/format-number";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Badge } from "#/ui/components/badge";
import { Button, buttonVariants } from "#/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import { Skeleton } from "#/ui/components/skeleton";
import { CopySeriesDialog } from "./copy-series-dialog";
import { seriesHeader, writeSeriesCsv } from "./csv";
import { exactFit, readAxis, readSeriesTable } from "./fit";
import { LoadSeriesDialog } from "./load-series-dialog";
import {
	isTimedPaste,
	pastedEdits,
	pastedFile,
	usePastedText,
} from "./pasted-file";
import {
	CELL_CLASSES,
	type Column,
	rowId,
	SeriesCellEditor,
	SeriesEditContext,
	type TimestepRow,
	timestepRows,
	ValueCell,
	withEditedValues,
} from "./series-cells";
import {
	axisFingerprint,
	badCells,
	editedSeries,
	extendedFloat,
	fallbackOf,
	invalidCells,
	type SeriesCells,
	type SeriesDraft,
	withEdits,
	withoutSeries,
	withValues,
} from "./series-draft";
import { CellProblems, RangeTools } from "./series-grid-tools";
import { type SeriesAddress, seriesQueryOptions } from "./series-read";
import { Statistics } from "./series-statistics";
import { ifMatch, settle } from "./series-write";
import { isReadOnly, ReadOnlyBadge, ShownVersion } from "./shown-version";
import { outputTable, trackSeriesWritten } from "./track-series";
import { useSeriesCellEditing } from "./use-series-cell-editing";
import { saveCsv } from "./wide-series-actions";

// `value` is the component's static value for the field, unset as `undefined`.
export interface SeriesTarget {
	field: FieldDescription;
	component: string;
	value: unknown;
}

interface SeriesSheetProps {
	network: Network;
	type: string;
	componentType: string;
	target: SeriesTarget | undefined;
	// The series' length from the series index, or undefined where none is held.
	held: number | undefined;
	// True where only the series draft holds the series, so none is saved to read.
	draftOnly?: boolean;
	// True for a component the draft creates: Load and Copy then go into the draft.
	created?: boolean;
	onOpenChange: (open: boolean) => void;
}

export function SeriesSheet({
	target,
	onOpenChange,
	...props
}: SeriesSheetProps) {
	return (
		<Sheet open={target !== undefined} onOpenChange={onOpenChange}>
			<SheetContent className="gap-0 data-[side=right]:sm:max-w-3xl">
				{target !== undefined && (
					<SeriesPanel
						key={`${target.component}.${target.field.name}`}
						target={target}
						onClose={() => onOpenChange(false)}
						{...props}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
}

type PanelProps = Omit<SeriesSheetProps, "target" | "onOpenChange"> & {
	target: SeriesTarget;
	onClose: () => void;
};

function SeriesPanel(props: PanelProps) {
	const { network, target, held } = props;
	const current = useQuery(
		getGetNetworkQueryOptions(network.project, network.name),
	);
	if (!target.field.is_output && current.data === undefined) {
		return (
			<>
				<PanelHeader
					network={network}
					field={target.field}
					component={target.component}
					held={held !== undefined}
				/>
				<div className="p-4">
					{current.isError ? (
						<Alert variant="destructive">
							<AlertTitle>Could not read the network.</AlertTitle>
							<AlertDescription>
								{readProblem(current.error)?.detail ?? "Try again later."}
							</AlertDescription>
						</Alert>
					) : (
						<Skeleton className="h-16 w-full" />
					)}
				</div>
			</>
		);
	}
	return (
		<SeriesBoard
			{...props}
			readOnly={isReadOnly(
				target.field,
				network.version_id,
				current.data?.version_id,
			)}
		/>
	);
}

type Action = "load" | "copy" | "remove";

const NO_CELLS: SeriesCells = {};

function SeriesBoard({
	network,
	type,
	target: { field, component, value },
	held,
	draftOnly: draftHeld = false,
	created = false,
	readOnly,
	onClose,
}: PanelProps & { readOnly: boolean }) {
	const draftOnly = draftHeld && !readOnly;
	const address: SeriesAddress = {
		project: network.project,
		network: network.name,
		type,
		attribute: field.name,
		component,
		...(readOnly && network.version_id != null
			? { version: network.version_id }
			: {}),
	};
	const series = useQuery({
		...seriesQueryOptions(address, field.is_output),
		enabled: held !== undefined && !draftOnly,
	});
	const loaded = useSeriesDraft(network.project, network.name);
	const draft = loaded?.draft;
	const cells = readOnly
		? NO_CELLS
		: (draft?.changes[type]?.[field.name]?.[component] ?? NO_CELLS);
	const stored = series.data;
	const labels = network.timesteps ?? [];
	const whole = readOnly
		? undefined
		: draft?.values?.[type]?.[field.name]?.[component];
	const drafted = useMemo(
		() => whole && Array.from(whole, extendedFloat),
		[whole],
	);
	const saved = useMemo<NetworkSeriesItem | undefined>(
		() =>
			stored ??
			(draftOnly && draft !== undefined
				? {
						version_id: draft.baseVersion,
						timesteps: labels,
						values: drafted ?? labels.map((): ExtendedFloat => "NaN"),
					}
				: undefined),
		[stored, draftOnly, draft, labels, drafted],
	);
	const column = useMemo<Column>(
		() => ({
			component,
			held: drafted ?? stored?.values,
			fallback: field.is_output ? undefined : fallbackOf(field, value),
			degrees: inDegrees(field),
		}),
		[component, stored, drafted, field, value],
	);
	const sources = useMemo(() => [column], [column]);
	const edits = useMemo(() => ({ [component]: cells }), [component, cells]);
	const rows = useMemo(
		() => timestepRows(saved?.timesteps ?? [], sources, edits),
		[saved, sources, edits],
	);
	const shown = useMemo(
		() => (saved === undefined ? [] : withEditedValues(saved.values, cells)),
		[saved, cells],
	);
	const editBase = useMemo(
		() =>
			saved === undefined
				? undefined
				: {
						version: saved.version_id,
						axis: axisFingerprint(saved.timesteps),
					},
		[saved],
	);
	const editing = useSeriesCellEditing({
		project: network.project,
		network: network.name,
		type,
		attribute: field.name,
		base: editBase,
		rows,
		sources,
	});
	const [uploading, setUploading] = useState(false);
	const [pasted, setPasted] = useState<File>();
	const area = useRef<HTMLDivElement>(null);
	const [copying, setCopying] = useState(false);
	const [removing, setRemoving] = useState(false);
	const [unsaved, setUnsaved] = useState<{
		action: Action;
		step: "ask" | "save";
	}>();
	// The rows a paste brought, held until the person has saved or discarded their edits.
	const pending = useRef<File>(undefined);
	const proceed = (action: Action) => {
		if (action === "load") {
			setPasted(pending.current);
			setUploading(true);
		} else if (action === "copy") {
			setCopying(true);
		} else {
			setRemoving(true);
		}
	};
	const cellCount = Object.keys(cells).length;
	const begin = (action: Action, paste?: File) => {
		pending.current = paste;
		if (cellCount > 0 && !created) {
			setUnsaved({ action, step: "ask" });
		} else {
			proceed(action);
		}
	};
	const baseVersion = draft?.baseVersion ?? network.version_id;
	const base =
		baseVersion == null
			? undefined
			: { version: baseVersion, axis: axisFingerprint(labels) };
	const intoDraft = (values: ExtendedFloat[]) => {
		if (base == null) {
			return;
		}
		editing.history.undoable(() =>
			editSeriesDraft(network.project, network.name, (current) =>
				withValues(
					current,
					base,
					{ type, attribute: field.name, component },
					values,
				),
			),
		);
	};
	const axis = useMemo(() => readAxis(labels), [labels]);
	const takeSeries = (text: string) => {
		const table = readSeriesTable(text);
		const [exact, ...more] =
			(writable &&
				loaded !== undefined &&
				"rows" in table &&
				exactFit(table, axis)) ||
			[];
		if (exact !== undefined && more.length === 0 && base != null) {
			const edits = pastedEdits(
				component,
				exact.values,
				editedSeries(column.held, labels.length, column.fallback, cells),
			);
			if (edits.length > 0) {
				editing.history.undoable(() =>
					editSeriesDraft(network.project, network.name, (current) =>
						withEdits(current, base, type, field.name, edits),
					),
				);
			}
			toast(
				edits.length === 0
					? "The pasted values match the series."
					: `Pasted ${plural(edits.length, "changed value")} into the draft.`,
			);
			return;
		}
		begin("load", pastedFile(text));
	};
	usePastedText(area, readOnly ? undefined : takeSeries);
	const takePaste = (text: string) => {
		if (!isTimedPaste(text, axis)) {
			return false;
		}
		takeSeries(text);
		return true;
	};
	const startFromStatic = () => {
		if (base == null || column.fallback === undefined) {
			return;
		}
		const text = String(column.fallback);
		editing.history.undoable(() =>
			editSeriesDraft(network.project, network.name, (current) =>
				withEdits(
					current,
					base,
					type,
					field.name,
					labels.map((_, index) => ({ component, index, text })),
				),
			),
		);
	};
	const writable =
		!readOnly &&
		labels.length > 0 &&
		(held === undefined || saved !== undefined);

	return (
		<div ref={area} className="contents">
			<PanelHeader
				network={network}
				field={field}
				component={component}
				held={held !== undefined}
				readOnly={readOnly}
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
				{held === undefined ? (
					<NoSeries
						component={component}
						field={field}
						value={value}
						readOnly={readOnly}
					/>
				) : series.isError ? (
					<Alert variant="destructive">
						<AlertTitle>Could not read the series.</AlertTitle>
						<AlertDescription>
							{readProblem(series.error)?.detail ?? "Try again later."}
						</AlertDescription>
					</Alert>
				) : saved === undefined || (!readOnly && loaded === undefined) ? (
					<Loading count={held} />
				) : (
					<SeriesEditor
						{...{
							network,
							component,
							field,
							readOnly,
							saved,
							shown,
							rows,
							cells,
							draftCells: draft,
							editing,
							takePaste,
						}}
					/>
				)}
			</div>
			<div className="flex flex-wrap items-center gap-2 border-t p-4">
				{readOnly &&
					network.version_id != null &&
					field.series_support !== "none" && (
						<Link
							to="/projects/$project/networks/$name/components/$type/series"
							params={{
								project: network.project,
								name: network.name,
								type,
							}}
							search={{
								attribute: field.name,
								version: network.version_id,
							}}
							className={buttonVariants({ variant: "outline" })}
						>
							<TableIcon data-icon="inline-start" />
							Open in grid
						</Link>
					)}
				{!readOnly && (
					<>
						{held === undefined && (
							<Button
								variant="outline"
								disabled={labels.length === 0}
								onClick={() =>
									saveCsv(
										`${component}-${field.name}.csv`,
										writeSeriesCsv(
											seriesHeader(field.name, field.unit),
											labels,
										),
									)
								}
							>
								<DownloadSimpleIcon data-icon="inline-start" />
								Download CSV template
							</Button>
						)}
						<Button
							variant="outline"
							disabled={!writable}
							onClick={() => begin("load")}
						>
							<UploadSimpleIcon data-icon="inline-start" />
							Load CSV
						</Button>
						<Button
							variant="outline"
							disabled={!writable}
							onClick={() => begin("copy")}
						>
							<CopyIcon data-icon="inline-start" />
							Copy another
						</Button>
						{held === undefined && column.fallback !== undefined && (
							<Button
								variant="outline"
								disabled={!writable || base == null}
								onClick={startFromStatic}
							>
								<EqualsIcon data-icon="inline-start" />
								Start with static series
							</Button>
						)}
						{draftOnly ? (
							<Button
								variant="ghost"
								className="text-destructive hover:text-destructive"
								onClick={() => {
									editSeriesDraft(network.project, network.name, (current) =>
										withoutSeries(current, type, field.name, component),
									);
									onClose();
								}}
							>
								<TrashIcon data-icon="inline-start" />
								Remove series
							</Button>
						) : (
							held !== undefined && (
								<RemoveSeries
									address={address}
									version={stored?.version_id}
									asking={removing}
									onAskingChange={setRemoving}
									onRequest={() => begin("remove")}
									onRemoved={onClose}
								/>
							)
						)}
					</>
				)}
				<div className="ms-auto flex items-center gap-2">
					{held !== undefined && !draftOnly && (
						<DownloadMenu
							type={type}
							component={component}
							field={field}
							series={saved}
						/>
					)}
					<Button onClick={onClose}>Done</Button>
				</div>
			</div>
			{!readOnly && unsaved !== undefined && (
				<>
					<AlertDialog
						open={unsaved.step === "ask"}
						onOpenChange={(open) => {
							if (!open) {
								setUnsaved(undefined);
							}
						}}
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>
									Unsaved edits to {component}
								</AlertDialogTitle>
								<AlertDialogDescription>
									{plural(cellCount, "cell")} of {field.name}{" "}
									{cellCount === 1 ? "is" : "are"} in the draft. Writing a new
									version first would leave {cellCount === 1 ? "it" : "them"}{" "}
									out of date.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<Button
									variant="outline"
									onClick={() => {
										editSeriesDraft(network.project, network.name, (current) =>
											withoutSeries(current, type, field.name, component),
										);
										proceed(unsaved.action);
										setUnsaved(undefined);
									}}
								>
									Discard edits
								</Button>
								<Button
									onClick={() => setUnsaved({ ...unsaved, step: "save" })}
								>
									Save draft…
								</Button>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
					<SaveDraftDialog
						project={network.project}
						network={network.name}
						heading="Save the draft"
						open={unsaved.step === "save"}
						onOpenChange={(open) => {
							if (!open) {
								setUnsaved(undefined);
							}
						}}
						onSaved={() => proceed(unsaved.action)}
					/>
				</>
			)}
			{!readOnly && (
				<>
					<LoadSeriesDialog
						network={network}
						address={address}
						held={saved}
						fallback={column.fallback}
						{...(created && { intoDraft })}
						{...(pasted !== undefined && { pasted })}
						open={uploading}
						onOpenChange={(open) => {
							setUploading(open);
							if (!open) {
								setPasted(undefined);
							}
						}}
					/>
					<CopySeriesDialog
						network={network}
						address={address}
						unit={field.unit}
						held={saved}
						{...(created && { intoDraft })}
						open={copying}
						onOpenChange={setCopying}
					/>
				</>
			)}
		</div>
	);
}

function Loading({ count }: { count: number }) {
	return (
		<div role="status" className="flex min-h-0 flex-1 flex-col gap-3">
			<p className="text-muted-foreground text-sm">
				Loading {plural(count, "value")}…
			</p>
			<Skeleton className="h-14 w-full" />
			<Skeleton className="h-40 w-full" />
			<Skeleton className="min-h-0 w-full flex-1" />
		</div>
	);
}

function NoSeries({
	component,
	field,
	value,
	readOnly,
}: {
	component: string;
	field: FieldDescription;
	value: unknown;
	readOnly: boolean;
}) {
	return (
		<>
			<p className="text-sm">
				<span className="font-medium">No series held.</span>{" "}
				<span className="text-muted-foreground">
					{component} uses one value for every timestep.
				</span>
			</p>
			{!readOnly && (
				<p className="text-muted-foreground text-sm">
					{fallbackSentence(field, value)}
				</p>
			)}
		</>
	);
}

function SeriesEditor({
	network,
	component,
	field,
	readOnly,
	saved,
	shown,
	rows,
	cells,
	draftCells: draft,
	editing,
	takePaste,
}: {
	network: Network;
	component: string;
	field: FieldDescription;
	readOnly: boolean;
	saved: NetworkSeriesItem;
	shown: ExtendedFloat[];
	rows: TimestepRow[];
	cells: SeriesCells;
	draftCells: SeriesDraft | undefined;
	editing: ReturnType<typeof useSeriesCellEditing>;
	takePaste: (text: string) => boolean;
}) {
	const { history, write, clear, fillDown, editScope } = editing;
	const [range, setRange] = useState<CellRange>();
	const grid = useRef<DataGridHandle>(null);
	const [setting, setSetting] = useState<CellRange>();
	const steps = range?.rowIds.map(Number);
	const first = steps?.reduce((low, step) => Math.min(low, step));
	const last = steps?.reduce((high, step) => Math.max(high, step));
	const highlight = useMemo(
		() =>
			first === undefined || last === undefined
				? undefined
				: { from: first, to: last },
		[first, last],
	);
	const [goTo, setGoTo] = useState<GridCell>();
	const columns = useMemo<DataGridColumn<TimestepRow>[]>(
		() => [
			{
				colId: "timestep",
				headerName: "Timestep",
				valueGetter: ({ data }) =>
					data === undefined ? undefined : timestepLabel(data.label),
				exportValue: (row) => row.label,
				flex: 1,
				suppressNavigable: true,
				cellClass: "font-mono text-[0.8rem] text-muted-foreground",
			},
			{
				colId: component,
				headerName: field.name,
				headerSubtitle: displayUnit(field) ?? undefined,
				...(inDegrees(field) && {
					exportValue: (row: TimestepRow) =>
						row.cells[component]?.radians ?? row.cells[component]?.text ?? null,
				}),
				valueGetter: ({ data }) => data?.cells[component]?.text,
				cellRenderer: ValueCell,
				numeric: true,
				sortable: false,
				flex: 1,
				editable: !readOnly,
				...(readOnly ? {} : { editor: SeriesCellEditor }),
				cellClass: (row) =>
					cn(row && CELL_CLASSES[row.cells[component]?.state ?? "empty"]),
			},
		],
		[component, field, readOnly],
	);
	const degrees = inDegrees(field);
	const plotted = useMemo(
		() => (degrees ? degreesOf(shown) : shown),
		[degrees, shown],
	);
	const problems = badCells({ [component]: cells });
	const elsewhere = invalidCells(draft) - problems.length;

	return (
		<>
			<Statistics values={plotted} />
			<LineChart
				labels={saved.timesteps}
				values={plotted}
				label={`${field.name} of ${component} over time`}
				highlight={highlight}
				onStepClick={(step) =>
					setGoTo({ rowId: String(step), colId: component })
				}
			/>
			<RangeTools
				range={range}
				grid={grid}
				{...(!readOnly && {
					editing: { history, onSet: setSetting, onFillDown: fillDown },
				})}
			/>
			{!readOnly && (
				<CellProblems
					cells={problems}
					labels={saved.timesteps}
					elsewhere={elsewhere}
					onGoTo={({ index }) =>
						setGoTo({ rowId: String(index), colId: component })
					}
				/>
			)}
			<div className="flex min-h-48 flex-1 flex-col">
				<SeriesEditContext value={editScope}>
					<DataGrid
						handle={grid}
						aria-label="Timesteps"
						key={`${network.name}/${component}/${field.name}`}
						columns={columns}
						rows={rows}
						rowId={rowId}
						focusCell={goTo}
						cellRange
						onCellRangeChange={setRange}
						{...(!readOnly && {
							onPaste: write,
							takePaste,
							onCellRangeClear: clear,
							onCellRangeFillDown: fillDown,
							onUndo: history.undo,
						})}
						empty={
							<p className="text-muted-foreground text-sm">
								{network.name} has no time axis.
							</p>
						}
					/>
				</SeriesEditContext>
			</div>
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

function DownloadMenu({
	type,
	component,
	field,
	series,
}: {
	type: string;
	component: string;
	field: FieldDescription;
	series: NetworkSeriesItem | undefined;
}) {
	const downloadCsv = (held: NetworkSeriesItem) => {
		saveCsv(
			`${component}-${field.name}.csv`,
			writeSeriesCsv(
				seriesHeader(field.name, field.unit),
				held.timesteps,
				held.values,
			),
		);
		if (field.is_output) {
			track("results_downloaded", {
				table: outputTable(type, field.name),
			});
		}
	};
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={<Button variant="outline" size="icon" aria-label="More" />}
			>
				<DotsThreeIcon weight="bold" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuItem
					disabled={series === undefined}
					onClick={() => series && downloadCsv(series)}
				>
					<DownloadSimpleIcon />
					Download CSV
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function PanelHeader({
	network,
	field,
	component,
	held,
	readOnly = false,
}: {
	network: Network;
	field: FieldDescription;
	component: string;
	held: boolean;
	readOnly?: boolean;
}) {
	return (
		<SheetHeader className="border-b">
			<div className="flex items-center gap-2 pr-8">
				<SheetTitle className="font-normal">
					<Mono>{component}</Mono>
					{" · "}
					<Mono>{field.name}</Mono>
				</SheetTitle>
				{held && <Badge variant="outline">series</Badge>}
				{readOnly && <ReadOnlyBadge />}
			</div>
			<SheetDescription>
				{[
					displayUnit(field) === null
						? undefined
						: `Unit: ${displayUnit(field)}.`,
					`One value per timestep of ${network.name}.`,
				]
					.filter(Boolean)
					.join(" ")}
			</SheetDescription>
			{readOnly && network.version_id != null && (
				<p className="text-muted-foreground text-sm">
					<ShownVersion
						project={network.project}
						network={network.name}
						versionId={network.version_id}
					/>
				</p>
			)}
		</SheetHeader>
	);
}

function fallbackSentence(field: FieldDescription, value: unknown): string {
	if (field.series_support === "required") {
		return `${field.name} takes a series only; it has no static value.`;
	}
	if (value !== undefined && value !== null) {
		return `Without a series, ${field.name} falls back to ${displayValue(value)}.`;
	}
	return field.default === null
		? `Without a series, ${field.name} has no value.`
		: `Without a series, ${field.name} falls back to ${displayValue(field.default)} (the default).`;
}

function RemoveSeries({
	address,
	version,
	asking,
	onAskingChange: setAsking,
	onRequest,
	onRemoved,
}: {
	address: SeriesAddress;
	version: string | undefined;
	asking: boolean;
	onAskingChange: (asking: boolean) => void;
	onRequest: () => void;
	onRemoved: () => void;
}) {
	const queryClient = useQueryClient();
	const remove = useDeleteNetworkSeriesItem({
		request: { headers: ifMatch(version) },
	});
	const { project, network, type, attribute, component } = address;

	const confirm = async () => {
		try {
			await remove.mutateAsync({
				project,
				name: network,
				type,
				attribute,
				componentName: component,
			});
		} catch (error) {
			setAsking(false);
			const problem = readProblem(error);
			const slug = problem === undefined ? undefined : problemSlug(problem);
			if (slug === "precondition-failed" || slug === "version-conflict") {
				await settle(queryClient, { project, name: network });
			}
			toast.error(problem?.detail ?? "Could not remove the series.");
			return;
		}
		trackSeriesWritten("series_edited", [type]);
		await settle(queryClient, { project, name: network });
		setAsking(false);
		toast.success(`Removed the ${attribute} series of ${component}.`);
		onRemoved();
	};

	return (
		<>
			<Button
				variant="ghost"
				className="text-destructive hover:text-destructive"
				disabled={version === undefined}
				onClick={onRequest}
			>
				<TrashIcon data-icon="inline-start" />
				Remove series
			</Button>
			<AlertDialog
				open={asking}
				onOpenChange={(open) => {
					if (!remove.isPending) {
						setAsking(open);
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							Remove the {attribute} series of {component}?
						</AlertDialogTitle>
						<AlertDialogDescription>
							Saves a new version of {network} without it.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={remove.isPending}>
							Keep it
						</AlertDialogCancel>
						<Button
							variant="destructive"
							disabled={remove.isPending}
							onClick={() => void confirm()}
						>
							{remove.isPending ? "Removing…" : "Remove series"}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
