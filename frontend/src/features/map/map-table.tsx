import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	createContext,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { ColumnFilterChips } from "@/components/column-filter";
import type {
	DataGridCellProps,
	DataGridColumn,
	DataGridHandle,
	DataGridMenuItem,
} from "@/components/data-grid";
import { TooltipButton } from "@/components/tooltip-button";
import { AddRow } from "@/features/components/add-row";
import type { ColumnChecklistSource } from "@/features/components/column-checklist";
import { ColumnChooser } from "@/features/components/column-chooser";
import { ComponentGrid } from "@/features/components/component-grid";
import { ADD_OUTLINE } from "@/features/components/constants";
import { DraftMark } from "@/features/components/draft-mark";
import { NoMatchingRows } from "@/features/components/no-matching-rows";
import {
	type AddFrom,
	trackAdded,
	trackTypeOpened,
} from "@/features/components/track-edits";
import { useColumnFilters } from "@/features/components/use-column-filters";
import { useColumnViews } from "@/features/components/use-column-views";
import { useStartingValues } from "@/features/components/use-starting-values";
import { useTypeEditScope } from "@/features/components/use-type-edit-scope";
import { useTypeReferences } from "@/features/components/use-type-references";
import { useTypeSeries } from "@/features/components/use-type-series";
import {
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	gridFields,
	isAdvancedType,
	referenceFields,
	savedRowId,
	tickId,
} from "@/features/components/utils";
import { type DraftRow, overlayRows } from "@/features/drafts/draft";
import type { DraftRecord } from "@/features/drafts/record";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { useInspector } from "@/features/inspector/use-inspector";
import {
	MAP_TYPE_GLYPH,
	MAP_TYPES,
	type MapType,
} from "@/features/map/constants";
import type { Selection } from "@/features/map/selection";
import { tableAt } from "@/features/map/selection";
import { useMapColumnFilters } from "@/features/map/use-map-column-filters";
import { useMapTable } from "@/features/map/use-map-table";
import { holdsRow } from "@/features/map/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import {
	networkOverviewQueryOptions,
	typeLabel,
	typeNoun,
	typeNounOne,
} from "@/features/networks/utils";
import { placeLink } from "@/features/shell/place-link";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import {
	ExternalLinkIcon,
	PanelBottomCloseIcon,
	PanelBottomOpenIcon,
	PlusIcon,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

type MapTableRow = {
	type: MapType;
	flies: ReadonlySet<string>;
	onFly: (selection: Selection, id: string | undefined) => void;
};

const RowActions = createContext<MapTableRow | null>(null);

const NO_ROWS: ComponentBody[] = [];

const ROW_CLASSES = { "group/row": () => true };

const NO_FIELDS: never[] = [];

const isDeleted = (row: DraftRow) => row.status === "deleted";

const clearReveal = () => useMapTable.setState({ reveal: null });

function MapTableName({ data }: DataGridCellProps<DraftRow>) {
	const { t } = useLingui();
	const actions = useContext(RowActions);
	if (data === undefined || actions === null) return null;
	const added = data.saved === undefined;
	const name = data.key;
	const label = (
		<span
			className={cn("truncate", data.status === "deleted" && "line-through")}
		>
			{data.body.name}
		</span>
	);
	return (
		<div className="relative flex h-full items-center">
			{data.status === "deleted" || !holdsRow(actions.flies, data) ? (
				<span className="flex h-full min-w-0 flex-1 items-center px-2.5">
					{label}
				</span>
			) : (
				<Button
					variant="link"
					size="xs"
					className="h-full min-w-0 flex-1 justify-start rounded-none px-2.5 text-foreground"
					// The second click of a double-click opens the name's editor rather than flying
					// the map again.
					onClick={(event) => {
						if (event.detail > 1) return;
						actions.onFly({ type: actions.type, name }, data.id);
					}}
				>
					{label}
				</Button>
			)}
			{added && <DraftMark label={t`Added in your draft`} />}
			{data.status !== "deleted" && data.changed.includes("name") && (
				<DraftMark label={t`Edited in your draft`} />
			)}
		</div>
	);
}

const IDENTITY: DataGridColumn<DraftRow>[] = [
	{
		colId: "name",
		headerName: "name",
		pinned: "left",
		initialWidth: 200,
		minWidth: 160,
		suppressMovable: true,
		cellClass: "px-0!",
		valueGetter: ({ data }) => data?.body.name,
		cellRenderer: MapTableName,
	},
];

export function MapTable({
	count,
	project,
	name,
	version,
	pinned,
	open,
	type,
	picked,
	members,
	flies,
	held: heldDraft,
	filter,
	chip,
	container,
	onType,
	onOpen,
	onClose,
	onClearFilter,
	onFly,
	onInspect,
}: {
	count: (type: MapType) => number;
	project: string;
	name: string;
	version: string;
	pinned?: string;
	open: boolean;
	type: MapType;
	picked: string | null;
	members: ReadonlySet<string>;
	flies: ReadonlySet<string>;
	held?: DraftRecord;
	filter: string | null;
	chip: ReactNode;
	container: RefObject<HTMLElement | null>;
	onType: (type: MapType) => void;
	onOpen: () => void;
	onClose: () => void;
	onClearFilter: () => void;
	// A draft create's id, so a fly the prompt holds can check the row still names it.
	onFly: (selection: Selection, id: string | undefined) => void;
	onInspect: (selection: Selection) => void;
}) {
	const { t, i18n } = useLingui();
	const at = tableAt({ project, name, version: pinned });
	const reveal = useMapTable((state) =>
		state.reveal?.at === at && state.reveal.type === type
			? state.reveal.name
			: null,
	);
	// The map names a row; the grid knows an added one by its create's id.
	const gridIdOf = useRef((name: string) => name);
	const registerGrid = useCallback(
		(grid: DataGridHandle | null) => {
			const named = grid && {
				...grid,
				selectRow: (id: string | null) =>
					grid.selectRow(id === null ? null : gridIdOf.current(id)),
				scrollToRow: (id: string) => grid.scrollToRow(gridIdOf.current(id)),
			};
			useMapTable.setState({ grid: named, shows: at });
			return () =>
				useMapTable.setState((state) =>
					state.grid === named ? { grid: null, shows: null } : {},
				);
		},
		[at],
	);
	const rows = useQuery({
		...componentRowsQueryOptions(project, name, type, version),
		enabled: open,
	});
	// Read only while the table is open.
	const { types, description, typeItems, tokens } = useTypeReferences(
		open ? "pypsa" : "",
		type,
	);
	const live = useDraft(
		project,
		name,
		pinned === undefined && heldDraft === undefined,
	);
	const draft = heldDraft ?? live;
	const liveRecord = useDraftRecord(
		project,
		name,
		pinned === undefined && heldDraft === undefined,
	);
	const network = useQuery({
		...networkOverviewQueryOptions(project, name, pinned),
		enabled: open,
	});
	const seriesIndex = useQuery({
		...componentSeriesQueryOptions(project, name, rows.data?.version_id ?? ""),
		enabled: open && rows.data !== undefined,
	});
	const inspecting = useInspector(
		(state) => state.target?.project === project && state.target.name === name,
	);
	const inspected = inspecting ? picked : null;
	const items = rows.data?.items;
	const { draftSeries, series } = useTypeSeries({
		type,
		held: seriesIndex.data?.series,
		record: heldDraft ?? liveRecord,
		network: network.data,
		versionId: rows.data?.version_id,
	});
	const references = useMemo(
		() =>
			description.data === undefined || typeItems === undefined
				? undefined
				: { fields: referenceFields(description.data), tokens },
		[description.data, typeItems, tokens],
	);
	const overlaid = useMemo(
		() =>
			description.data === undefined
				? []
				: overlayRows(
						draft,
						type,
						description.data.component_type,
						items ?? NO_ROWS,
						references,
					),
		[draft, items, type, description.data, references],
	);
	// Each row as saved and as drafted, so a field only the draft sets gets a column.
	const bodies = useMemo(
		() =>
			overlaid.flatMap((row) =>
				row.saved === undefined || row.saved === row.body
					? [row.body]
					: [row.saved, row.body],
			),
		[overlaid],
	);
	const fields = useMemo(
		() =>
			description.data === undefined
				? []
				: gridFields(description.data, bodies, series),
		[description.data, bodies, series],
	);
	// Only the draft's references need the framework's types to show the rows, and an
	// earlier version shows no draft. A read that failed again after it once answered
	// keeps what it answered.
	const drafted = pinned === undefined;
	const error =
		(rows.data === undefined && rows.error) ||
		(description.data === undefined && description.error) ||
		(drafted && typeItems === undefined && types.error) ||
		(seriesIndex.data === undefined && seriesIndex.error) ||
		null;
	const loading =
		rows.data === undefined ||
		description.data === undefined ||
		(drafted && typeItems === undefined) ||
		seriesIndex.data === undefined;
	// The views' identity columns need the types on every version.
	const viewsReady = !loading && !error && typeItems !== undefined;
	const {
		shownFields,
		shownSeries,
		listed: chosen,
		visible,
		choose,
		outputValues,
		picker,
		axis,
		axisError,
	} = useColumnViews({
		grid: "map_table",
		project,
		name,
		version: pinned,
		framework: "pypsa",
		type,
		description: description.data,
		typeItems,
		fields,
		rows: overlaid,
		bodies,
		series,
		versionId: rows.data?.version_id,
		outputs: rows.data?.outputs,
		ready: viewsReady,
		enabled: open,
	});
	const scope = useTypeEditScope({
		project,
		name,
		version: pinned,
		framework: open ? "pypsa" : "",
		type,
		fields: shownFields,
		rows:
			rows.data === undefined
				? undefined
				: { items: rows.data.items, version: rows.data.version_id },
	});
	// A stale draft writes by name onto its own base, where the bus filter can hide the
	// row it would change; the stale band asks for it to be re-applied first.
	const stale = useStaleDraft(project, name, pinned === undefined);
	const editing =
		stale === undefined && heldDraft === undefined ? scope : undefined;
	const start = useStartingValues(editing);
	// Counts each change of scope, the table closing and the page closing, so an add
	// whose listings were read across one writes nothing.
	const scopeGeneration = useRef(0);
	const scopeKey = useRef(`${open}|${editing?.key}`);
	useLayoutEffect(() => {
		const key = `${open}|${editing?.key}`;
		if (scopeKey.current === key) return;
		scopeKey.current = key;
		scopeGeneration.current += 1;
	});
	useLayoutEffect(
		() => () => {
			scopeGeneration.current += 1;
		},
		[],
	);
	useEffect(() => {
		if (editing === undefined) useMapTable.getState().grid?.cancelEdit();
	}, [editing]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the nouns read the global locale, which `t` follows
	const noun = useMemo(
		() => ({ one: typeNounOne(type) ?? typeNoun(type), other: typeNoun(type) }),
		[type, t],
	);
	const [addedFocus, setAddedFocus] = useState<{
		rowId: string;
		colId: string;
	}>();
	const addRow = async (from: AddFrom) => {
		if (editing === undefined) return;
		onClearFilter();
		const base = noun.one;
		const generation = scopeGeneration.current;
		const starting = await start();
		if (scopeGeneration.current !== generation) return;
		const added = editing.addRow(t`New ${base}`, starting);
		if (added === undefined) return;
		trackAdded(type, "row", 1, "map_table", from);
		setAddedFocus({ rowId: added, colId: "name" });
	};
	const { one } = noun;
	const clearAddedFocus = useCallback(() => setAddedFocus(undefined), []);
	const addsRows = pinned === undefined && editing !== undefined;
	const actions = { type, flies, onFly };
	const rowMenuItems = useCallback(
		(row: DraftRow): DataGridMenuItem[] => {
			const name = row.key;
			if (inspected === name)
				return [
					{
						label: t`Close inspector`,
						onSelect: () => useInspector.getState().target?.onClose(),
					},
				];
			const editable =
				editing !== undefined &&
				row.status !== "created" &&
				row.status !== "deleted";
			return [
				{
					label: editable ? t`Edit…` : t`Open in inspector`,
					onSelect: () => onInspect({ type, name }),
				},
			];
		},
		[inspected, editing, type, onInspect, t],
	);
	const listed = useMemo(
		() =>
			filter === null
				? overlaid
				: overlaid.filter((each) => holdsRow(members, each)),
		[overlaid, filter, members],
	);
	const idOf = useCallback(
		(name: string) => {
			const row = listed.find((each) => each.key === name);
			return row === undefined ? savedRowId(name) : tickId(row);
		},
		[listed],
	);
	gridIdOf.current = idOf;
	const mapFilters = useMapColumnFilters(at, type);
	// Every row, as the bus filter only narrows what the checklists count: a filter
	// written from the bus's values alone would hide values other buses hold.
	const columnFilters = useColumnFilters({
		...mapFilters,
		fields: loading ? NO_FIELDS : shownFields,
		rows: overlaid,
		series: shownSeries,
		outputs: outputValues,
		beside: undefined,
	});
	const { hidden } = columnFilters;
	const rowFilter = useCallback(
		(row: DraftRow) => !hidden.has(tickId(row)),
		[hidden],
	);
	const countsRow = useCallback(
		(row: DraftRow) => filter === null || holdsRow(members, row),
		[filter, members],
	);
	// The grid scrolls to a row only as it arrives, so a row the filters hide is shown
	// here once they are cleared.
	const clearedFor = useRef<string | null>(null);
	const revealPastFilters = useEffectEvent(
		(reveal: string | null, hidden: ReadonlySet<string>) => {
			if (reveal === null) return;
			if (hidden.has(idOf(reveal))) {
				clearedFor.current = reveal;
				void columnFilters.clear();
				return;
			}
			if (clearedFor.current !== reveal) return;
			clearedFor.current = null;
			if (useMapTable.getState().grid?.scrollToRow(reveal)) clearReveal();
		},
	);
	useEffect(() => {
		revealPastFilters(reveal, hidden);
	}, [reveal, hidden]);
	const liveRows = useMemo(
		() => listed.filter((row) => !isDeleted(row)).length,
		[listed],
	);
	const [shownRows, setShownRows] = useState(liveRows);
	// Set when the filters that hid every row are cleared, so focus waits for the rows.
	const focusOnRows = useRef(false);
	const onShownChange = useCallback(
		(count: number) => {
			setShownRows(count);
			const grid = useMapTable.getState().grid;
			if (!focusOnRows.current || !grid?.hasShownRows()) return;
			focusOnRows.current = false;
			if (document.activeElement === container.current) grid.focus();
		},
		[container],
	);
	const checklists = useMemo<ColumnChecklistSource>(
		() => ({
			project,
			name,
			version: rows.data?.version_id,
			earlier: pinned !== undefined,
			columns: columnFilters.columns,
			filters: columnFilters.filters,
			entriesOf: (colId) => columnFilters.entriesOf(colId, countsRow),
			cellsOf: (colId) => columnFilters.cellsOf(colId, countsRow),
			shown: shownRows,
			total: liveRows,
			onTick: columnFilters.tick,
			onOnly: columnFilters.only,
			onClear: columnFilters.remove,
			onSet: columnFilters.set,
		}),
		[
			project,
			name,
			rows.data?.version_id,
			pinned,
			columnFilters.columns,
			columnFilters.filters,
			columnFilters.entriesOf,
			columnFilters.cellsOf,
			columnFilters.tick,
			columnFilters.only,
			columnFilters.remove,
			columnFilters.set,
			countsRow,
			shownRows,
			liveRows,
		],
	);
	const focusPastChips = () => {
		const grid = useMapTable.getState().grid;
		if (grid?.hasShownRows()) {
			grid.focus();
			return;
		}
		focusOnRows.current = true;
		container.current?.focus();
	};
	const focusCell = useMemo(
		() => addedFocus && { ...addedFocus, rowId: idOf(addedFocus.rowId) },
		[addedFocus, idOf],
	);
	// A re-read keeps the rows it read; a version gone since is the page's to find.
	if (
		rows.data === undefined &&
		isApiNotFound(rows.error) &&
		!(
			pinned === undefined &&
			problemOf(rows.error)?.type === "/problems/version-not-found"
		)
	)
		throw notFound();

	return (
		<section
			aria-label={t`Component table`}
			className={cn(
				"flex flex-col border-t bg-card",
				open ? "min-h-0 flex-1" : "shrink-0",
			)}
		>
			<div className="@container/toolbar flex h-11 shrink-0 items-center gap-1 px-2">
				<ToggleGroup
					aria-label={t`Component types`}
					className="scroll-fade-x min-w-0 overflow-x-auto bg-transparent p-0"
					value={open ? [type] : []}
					onValueChange={([next]) => {
						if (next !== undefined) onType(next as MapType);
					}}
				>
					{MAP_TYPES.map((each) => (
						<ToggleGroupItem
							key={each}
							value={each}
							className="gap-1.5 px-2.5 font-normal data-pressed:bg-accent data-pressed:font-medium data-pressed:shadow-none hover:bg-accent"
						>
							<ComponentGlyph glyph={MAP_TYPE_GLYPH[each]} className="size-3" />
							{typeLabel(each)}
							<span className="text-xs text-foreground-faint tabular-nums">
								{i18n.number(count(each))}
							</span>
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<div className="min-w-2 flex-1 @max-xl/toolbar:min-w-0" />
				{open && (
					<ColumnChooser
						views={{
							...picker,
							disabled: !viewsReady,
							disabledReason:
								typeItems === undefined && types.error
									? t`Couldn't read the component types.`
									: undefined,
						}}
						crowded
						fields={chosen}
						visible={visible}
						disabled={loading || Boolean(error)}
						container={container}
						onChange={choose}
						onResetWidths={() =>
							useMapTable.getState().grid?.resetColumnWidths()
						}
					/>
				)}
				{open && addsRows && (
					<Button
						variant="outline"
						title={t`Add ${one}`}
						disabled={loading || Boolean(error)}
						className={cn(ADD_OUTLINE, "@max-3xl/toolbar:px-2")}
						onClick={() => addRow("toolbar")}
					>
						<PlusIcon />
						<span className="@max-3xl/toolbar:sr-only">{t`Add ${one}`}</span>
					</Button>
				)}
				{chip && (
					<div className="flex min-w-24 max-w-64 shrink-4 @max-xl/toolbar:min-w-9">
						{chip}
					</div>
				)}
				{open && (
					<ColumnFilterChips
						chips={columnFilters.chips}
						onRemove={columnFilters.remove}
						onClear={columnFilters.clear}
						onEmptied={focusPastChips}
					/>
				)}
				<div className="flex shrink-0 items-center gap-1">
					{open ? (
						<>
							<Tooltip>
								<TooltipTrigger
									render={
										<Link
											{...placeLink(project, name, pinned ?? null, {
												tab: "components",
												type,
											})}
											search={
												columnFilters.chips.length > 0
													? { filter: columnFilters.filters }
													: undefined
											}
											aria-label={t`Open in Components`}
											onClick={() =>
												trackTypeOpened(
													type,
													isAdvancedType(
														typeItems ?? [],
														network.data?.component_counts ?? {},
														type,
													),
													"map_table",
												)
											}
											className={buttonVariants({
												variant: "ghost",
												size: "icon",
											})}
										/>
									}
								>
									<ExternalLinkIcon />
								</TooltipTrigger>
								<TooltipContent side="top" container={container}>
									{t`Open in Components`}
								</TooltipContent>
							</Tooltip>
							<TooltipButton
								variant="ghost"
								size="icon"
								className="text-muted-foreground"
								label={t`Close table`}
								side="top"
								container={container}
								onClick={onClose}
							>
								<PanelBottomCloseIcon />
							</TooltipButton>
						</>
					) : (
						<TooltipButton
							variant="ghost"
							size="icon"
							className="text-muted-foreground"
							label={t`Show table`}
							side="top"
							container={container}
							onClick={onOpen}
						>
							<PanelBottomOpenIcon />
						</TooltipButton>
					)}
				</div>
			</div>
			{open && (
				<div className="flex min-h-0 flex-1 flex-col border-t">
					{error ? (
						<ReadFailed
							error={error}
							className="p-4"
							onRetry={() => {
								if (rows.error) void rows.refetch();
								if (description.error) void description.refetch();
								if (types.error) void types.refetch();
								if (seriesIndex.error) void seriesIndex.refetch();
							}}
						/>
					) : (
						<RowActions value={actions}>
							{loading ? (
								<div className="flex flex-col gap-3 p-4">
									<Skeleton className="h-7.5" />
									<Skeleton className="h-7.5" />
									<Skeleton className="h-7.5" />
								</div>
							) : (
								<ComponentGrid
									ref={registerGrid}
									type={type}
									label={typeLabel(type)}
									fields={shownFields}
									visible={visible}
									rows={listed}
									series={shownSeries}
									draftSeries={draftSeries}
									timesteps={axis}
									timestepsFailed={axisError !== undefined}
									outputs={outputValues}
									identity={IDENTITY}
									editing={editing}
									editGrid="map_table"
									rowMenuItems={rowMenuItems}
									noun={noun}
									selectOnArrival={picked === null ? null : idOf(picked)}
									focusCell={focusCell}
									onFocusCellUsed={clearAddedFocus}
									foot={
										addsRows ? (
											<AddRow noun={noun} onAdd={() => addRow("footer")} />
										) : undefined
									}
									scrollTo={reveal === null ? null : idOf(reveal)}
									onScrolledTo={clearReveal}
									compact
									rowClasses={ROW_CLASSES}
									checklists={checklists}
									rowFilter={columnFilters.chips.length > 0 ? rowFilter : null}
									onShownChange={onShownChange}
									onFocusCellHidden={(rowId) => {
										if (hidden.has(rowId)) void columnFilters.clear();
									}}
									noMatch={
										<NoMatchingRows
											lower={noun.other}
											columns={columnFilters.chips.map((each) => each.label)}
											others={[]}
											total={liveRows || listed.length}
											compact
											onClear={() => {
												void columnFilters.clear();
												focusPastChips();
											}}
										/>
									}
									noRows={addsRows ? undefined : null}
								/>
							)}
						</RowActions>
					)}
				</div>
			)}
		</section>
	);
}
