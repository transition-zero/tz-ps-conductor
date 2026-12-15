import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	useBlocker,
	useNavigate,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import type {
	ComponentBody,
	Constraint,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	useCallback,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { ColumnFilterChips } from "@/components/column-filter";
import { type DataGridHandle, inGridPopup } from "@/components/data-grid";
import {
	ErrorBoundary,
	ErrorBoundaryFallback,
} from "@/components/error-boundary";
import { PopupContainer } from "@/components/popup-container";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import {
	ComponentPanel,
	type PanelMode,
} from "@/features/component-panel/component-panel";
import { DiscardDialog } from "@/features/component-panel/discard-dialog";
import {
	namesCarrier,
	panelFieldId,
} from "@/features/component-panel/panel-fields";
import { useBeforeUnload } from "@/features/component-panel/use-before-unload";
import { AddMenu } from "@/features/components/add-menu";
import { AddRow } from "@/features/components/add-row";
import { ChangedFilter } from "@/features/components/changed-filter";
import type { ColumnChecklistSource } from "@/features/components/column-checklist";
import { ColumnChooser } from "@/features/components/column-chooser";
import { ComponentGrid } from "@/features/components/component-grid";
import { DeleteDialog } from "@/features/components/delete-dialog";
import { ExportMenu } from "@/features/components/export-menu";
import { FullViewButton } from "@/features/components/full-view-button";
import { GridBesidePanel } from "@/features/components/grid-beside-panel";
import {
	type DroppedFiles,
	ImportDialog,
} from "@/features/components/import-dialog";
import { NoMatchingRows } from "@/features/components/no-matching-rows";
import { ResultsBanner } from "@/features/components/results-banner";
import {
	type AddFrom,
	trackAdded,
	trackingApplied,
} from "@/features/components/track-edits";
import {
	TypeCard,
	TypeCardHeader,
	type TypeCardHeaderHandle,
	TypeCardSkeleton,
} from "@/features/components/type-card";
import { TypeList } from "@/features/components/type-list";
import { useAddWay } from "@/features/components/use-add-way";
import { useChangedOnly } from "@/features/components/use-changed-only";
import { useColumnFilters } from "@/features/components/use-column-filters";
import { useColumnViews } from "@/features/components/use-column-views";
import { useDeleteComponents } from "@/features/components/use-delete-components";
import type { EditScope } from "@/features/components/use-edit-scope";
import { useFullView } from "@/features/components/use-full-view";
import { useStartingValues } from "@/features/components/use-starting-values";
import { useTypeEditScope } from "@/features/components/use-type-edit-scope";
import { useTypeList } from "@/features/components/use-type-list";
import { useTypeReferences } from "@/features/components/use-type-references";
import { useTypeSeries } from "@/features/components/use-type-series";
import { useUrlColumnFilters } from "@/features/components/use-url-column-filters";
import {
	canStartSeries,
	carrierColours,
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	deletedReferenceIn,
	exportShown,
	gridFields,
	readOnlyNames,
	referenceFields,
	referenceRowsQueryOptions,
	savedRowId,
	seriesChangedNames,
	stepsOf,
	tableOf,
	tickId,
} from "@/features/components/utils";
import {
	CUSTOM_CONSTRAINTS,
	GLOBAL_CONSTRAINTS,
} from "@/features/constraints/constants";
import { ConstraintCellsPanel } from "@/features/constraints/constraint-cells-panel";
import {
	clashOf,
	constraintRows,
} from "@/features/constraints/constraint-draft";
import { ConstraintCheckContext } from "@/features/constraints/use-constraint-check-context";
import { useConstraintCheckSource } from "@/features/constraints/use-constraint-check-source";
import { useConstraintEditScope } from "@/features/constraints/use-constraint-edit-scope";
import { useConstraintMarks } from "@/features/constraints/use-constraint-marks";
import { useConstraintResults } from "@/features/constraints/use-constraint-results";
import { useGlobalConstraintResults } from "@/features/constraints/use-global-constraint-results";
import {
	currentName,
	type DraftRow,
	findEntry,
	overlayRows,
	sameValue,
	withoutShadowed,
} from "@/features/drafts/draft";
import {
	constraintPart,
	type DraftRecord,
	sameArray,
	seriesPart,
} from "@/features/drafts/record";
import { fallbackOf, seriesAt } from "@/features/drafts/series-draft";
import {
	createIdOf,
	draftKey,
	readDraft,
	readDraftRecord,
} from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { type BatchRefusal, sentCell, singular } from "@/features/drafts/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { useNetworkFileDrop } from "@/features/networks/use-network-file-drop";
import {
	networkOverviewQueryOptions,
	typeLabel,
	typeNoun,
	typeNounOne,
} from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { trackSettled } from "@/features/product-tips/track-settled";
import { addSeries } from "@/features/series/add-series";
import type { SeriesHoverCardContext } from "@/features/series/series-hover-card";
import { SeriesPanel } from "@/features/series/series-panel";
import { FullViewBar } from "@/features/shell/full-view-bar";
import { seriesPageLink } from "@/features/shell/tab-links";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import {
	WindowDropKind,
	WindowDropLine,
	WindowDropTag,
	WindowDropTitle,
} from "@/features/shell/window-drop";
import { sameSet } from "@/lib/same-set";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	CopyIcon,
	DownloadIcon,
	ListFilterIcon,
	Loader2Icon,
	PencilIcon,
	Trash2Icon,
	XIcon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

const NO_ROWS: ComponentBody[] = [];
const NO_FIELDS: readonly FieldDescription[] = [];
const NO_CONSTRAINTS: Constraint[] = [];
// The selection bar keeps this many pixels clear of the window edge, on each side.
const BAR_MARGIN = 16;
const NO_HELD = {};
const NO_REFUSALS: readonly BatchRefusal[] = [];
const NO_TICKS: string[] = [];
const NO_TIMESTEPS: readonly string[] = [];

// Whether the draft part that sent what was refused still holds it: an edit taken back
// by Undo, or a field set back, leaves nothing to mark. A cell the save did not send
// stays marked until it is edited.
function holdsRefused(
	record: DraftRecord | undefined,
	{
		entry,
		field,
		part,
		sentValue,
		sentOp,
		sentCells,
		sentValues,
	}: BatchRefusal,
): boolean {
	if (part === undefined) return true;
	if (record === undefined) return false;
	if (part === "components") {
		if (!sentCell(record, entry, field)) return false;
		const held = findEntry(record, entry);
		if (sentOp === "delete" && held?.op !== "delete") return false;
		if (held?.op !== "update" || sentValue === undefined) return true;
		return (
			field !== undefined &&
			Object.hasOwn(held.patch, field) &&
			sameValue(held.patch[field], sentValue)
		);
	}
	if (field === undefined) return false;
	const at = { type: entry.type, attribute: field, component: entry.name };
	const cells = seriesAt(record.series, at);
	const values = seriesAt(record.values, at);
	if (seriesAt(record.seriesRemoved, at) !== undefined) return true;
	if (cells === undefined && values === undefined) return false;
	if (sentCells === undefined && sentValues === undefined) return true;
	return sameValue(cells, sentCells) && sameArray(values, sentValues);
}

interface PanelSource {
	// "view" opens a custom constraint read-only.
	mode: "duplicate" | "edit" | "view";
	row: DraftRow;
	// The cell's field it was opened from.
	field?: string;
}

interface SeriesSource {
	row: DraftRow;
	field: FieldDescription;
}

// The save's refusals and Go to cell name an added constraint by its create's id.
const keyedConstraintRows = (
	...args: Parameters<typeof constraintRows>
): DraftRow[] =>
	constraintRows(...args).map((row) =>
		row.id === undefined ? row : { ...row, key: row.id },
	);

interface PanelRequest {
	source?: PanelSource;
	series?: SeriesSource;
	cells?: DraftRow;
	// The results column the cells opened from, where focus returns.
	cellsFrom?: string;
	// The panel a series panel opened from, which Back shows again.
	back?: PanelSource;
	// Starts the series in the draft, from the data as it stands once the switch is
	// accepted, and opens the panel when that is stored.
	add?: boolean;
	// The control an add in the panel was opened from.
	from?: AddFrom;
}

export interface ComponentsPageProps {
	project: string;
	name: string;
	version?: string;
	type: string;
}

// Whether, while a delete was read, the user took focus to a control away from the
// grid, the delete's dialog or menu and the control that started it. Full view's own
// wrapper is a dialog that owns no focus: its header controls count as moved on.
function focusMovedOn(opener: HTMLElement | undefined): boolean {
	const active = document.activeElement;
	return (
		active instanceof HTMLElement &&
		active !== document.body &&
		active !== opener &&
		active.closest(
			'[role="grid"], [role="dialog"]:not([data-full-view]), [role="alertdialog"], [role="menu"]',
		) === null
	);
}

export function ComponentsPage({
	project,
	name,
	version,
	type,
}: ComponentsPageProps) {
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const framework = network.data?.framework ?? "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const listHidden = useTypeList((state) => state.hidden);
	return (
		<div
			style={
				{
					"--components-height": "calc(100svh - var(--shell-height))",
				} as CSSProperties
			}
			className="flex flex-1 flex-col gap-3 pt-4 lg:h-(--components-height) lg:flex-none lg:flex-row lg:pe-4"
		>
			{!listHidden && (
				<TypeList
					project={project}
					name={name}
					version={version ?? null}
					type={type}
					declared={types.data?.items ?? []}
					counts={network.data?.component_counts ?? {}}
				/>
			)}
			<div
				className={cn(
					"flex h-(--components-height) min-h-0 min-w-0 shrink-0 flex-col px-4 pb-4 lg:h-auto lg:flex-1 lg:pe-0",
					listHidden ? "lg:ps-4" : "lg:ps-0",
				)}
			>
				<ComponentsPageCard
					key={`${project}/${name}/${version ?? ""}/${type}`}
					project={project}
					name={name}
					version={version}
					type={type}
				/>
			</div>
		</div>
	);
}

// Whether a create now under `name` holds the name of a saved row, or did when last seen
// under it; a create that did hands nothing on to that row once it goes.
function shadows(
	seen: { name: string; shadowed: boolean } | undefined,
	name: string,
	savedNames: ReadonlySet<string>,
) {
	return (seen?.name === name && seen.shadowed) || savedNames.has(name);
}

// Keyed by the type it shows, so its filter, sort and widths start afresh on another.
export function ComponentsPageCard({
	project,
	name,
	version,
	type,
}: ComponentsPageProps) {
	const { t, i18n } = useLingui();
	const title = useId();
	const navigate = useNavigate();
	const grid = useRef<DataGridHandle>(null);
	// A confirmed delete hands focus on once it is written; the dialog then moves none.
	const confirmed = useRef(false);
	const [quickFilter, setQuickFilter] = useState("");
	const searchCleared = useRef(false);
	const clearSearch = useCallback(() => {
		searchCleared.current = true;
		setQuickFilter("");
	}, []);
	const [ticked, setTicked] = useState(NO_TICKS);
	const [shownTicked, setShownTicked] = useState(NO_TICKS);
	const [view, setView] = useState<{
		count: number;
		filtered: boolean;
		// No row shows, not even a struck one, which the count leaves out.
		none: boolean;
	}>();
	const onShownChange = useCallback((count: number, filtered: boolean) => {
		const none = grid.current?.hasShownRows() === false;
		setView((was) =>
			was?.count === count && was.filtered === filtered && was.none === none
				? was
				: { count, filtered, none },
		);
	}, []);
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const access = useDraftAccess();
	const writes = access !== "earlier" && access !== "reader";
	const framework = network.data?.framework ?? "";
	const networkVersion = network.data?.version_id;
	// Custom constraints are a list on the network, read with it, with no series.
	const constraints = type === CUSTOM_CONSTRAINTS;
	const savedConstraints =
		(constraints && network.data?.constraints) || NO_CONSTRAINTS;
	const { typeItems, componentType, description, tokens, incoming } =
		useTypeReferences(framework, type);
	const rows = useQuery({
		...componentRowsQueryOptions(project, name, type, version),
		enabled: !constraints,
	});
	const seriesIndex = useQuery({
		...componentSeriesQueryOptions(project, name, rows.data?.version_id ?? ""),
		enabled: rows.data !== undefined,
	});
	// The rows are those of a version the network has moved past, such as one a save just
	// wrote, and are read again.
	const behind =
		version === undefined &&
		networkVersion !== undefined &&
		rows.data !== undefined &&
		rows.data.version_id !== networkVersion;
	// The network read gave out on an older version than the rows answered at, so
	// nothing will move the page onto a version both agree on until it is read again.
	const networkStuck = behind && network.isError;
	const router = useRouter();
	// The history's search, not the router's location: that one is re-written from the
	// parsed values, which turns a typed `1e3` into `1000`.
	const typed = useRouterState({
		select: () => router.history.location.search,
	});
	const only = useMemo(() => new Set(readOnlyNames(typed)), [typed]);
	const askedToAdd = new URLSearchParams(typed).has("add");
	const counts = network.data?.component_counts ?? {};
	const summary = typeItems?.find((each) => each.url_token === type);
	const label = typeLabel(type);
	const {
		full,
		enter: enterFull,
		exit: exitFull,
		ref: fullView,
		trigger: fullViewTrigger,
		region,
	} = useFullView(label, "components");
	const lower = typeNoun(type);
	// A read that failed again after it once answered keeps what it answered.
	const error =
		(constraints && network.data === undefined && network.error) ||
		(rows.data === undefined && rows.error) ||
		(description.data === undefined && description.error) ||
		(seriesIndex.data === undefined && seriesIndex.error) ||
		(behind && rows.isError && rows.error) ||
		(networkStuck && network.error) ||
		null;
	// Rows and the series read at their version, kept while a newer pair is read so the
	// grid keeps its sort, filters and widths; never one version's rows with another's
	// series.
	const fresh = constraints
		? network.data?.version_id == null
			? undefined
			: {
					items: savedConstraints as unknown as ComponentBody[],
					held: NO_HELD,
					outputs: undefined,
					version: network.data.version_id,
				}
		: rows.data !== undefined && seriesIndex.data !== undefined
			? {
					items: rows.data.items,
					held: seriesIndex.data.series,
					outputs: rows.data.outputs,
					version: rows.data.version_id,
				}
			: undefined;
	const [pair, setPair] = useState(fresh);
	if (
		fresh !== undefined &&
		(fresh.items !== pair?.items || fresh.held !== pair?.held)
	) {
		setPair(fresh);
	}
	const current = fresh ?? pair;
	const loaded = description.data !== undefined && current !== undefined;
	const showsGrid = !error && loaded;
	const items = current?.items ?? NO_ROWS;
	const savedNames = useMemo(
		() => new Set(items.map((each) => each.name)),
		[items],
	);
	const itemsNow = useRef(items);
	itemsNow.current = items;
	const record = useDraftRecord(project, name, version === undefined);
	const recordKey = draftKey(project, name);
	const held = useSaveVersion(
		(state) => state.refused[recordKey] ?? NO_REFUSALS,
	);
	const focus = useSaveVersion((state) => state.focus);
	// An earlier version's view never reaches the version a save writes.
	const saving = useSaveVersion(
		(state) => version === undefined && state.saving === recordKey,
	);
	const wrote = useSaveVersion((state) => state.wrote[recordKey]);
	const target =
		focus?.version === version &&
		focus?.project === project &&
		focus.name === name &&
		focus.type === type
			? focus
			: undefined;
	// An earlier version shows what it saved, without the draft.
	const draft = useDraft(project, name, version === undefined);
	const references = useMemo(
		() =>
			description.data === undefined || typeItems === undefined
				? undefined
				: { fields: referenceFields(description.data), tokens },
		[description.data, typeItems, tokens],
	);
	const constraintsHeld = constraints ? constraintPart(record) : undefined;
	const draftRows = useMemo(
		() =>
			constraints
				? keyedConstraintRows(constraintsHeld, savedConstraints)
				: withoutShadowed(
						overlayRows(draft, type, componentType, items, references),
					),
		[
			constraints,
			constraintsHeld,
			savedConstraints,
			draft,
			type,
			componentType,
			items,
			references,
		],
	);
	const bodies = useMemo(
		() =>
			draftRows.flatMap((row) =>
				row.saved === undefined || row.saved === row.body
					? [row.body]
					: [row.saved, row.body],
			),
		[draftRows],
	);
	// A tick on a row a refresh removed would linger and hold the menu's Delete off the
	// range. A row a filter hides is loaded. A saved draft's created or renamed row comes
	// back keyed by its name, so its tick follows from the draft id or old key to that
	// name. The draft can clear before the refetch lands, or in another tab, so the name
	// is held until it appears or the rows are read at a newer version without it. A create
	// that shadowed a saved row of its name never hands its tick to that row.
	const createdKeys = useRef(
		new Map<string, { name: string; shadowed: boolean; discards: number }>(),
	);
	const awaited = useRef(
		new Map<
			string,
			{ name: string; version: string | undefined; discards: number }
		>(),
	);
	const tickedNow = useRef(ticked);
	tickedNow.current = ticked;
	// This tab's Discard hands nothing on: a saved row of a discarded create's name is
	// another component. A wait follows only if no discard was stored since its create.
	const discards = useDiscardDraft((state) => state.discards[recordKey] ?? 0);
	const discardsNow = useRef(discards);
	discardsNow.current = discards;
	const loadedRows = current === undefined ? undefined : draftRows;
	const rowsVersion = current?.version;
	useEffect(() => {
		if (loadedRows === undefined) return;
		const ids = new Set(loadedRows.map(tickId));
		const prune = (each: string[]) => {
			const kept = each.filter((id) => ids.has(id));
			return kept.length === each.length ? each : kept;
		};
		const followed: string[] = [];
		for (const id of tickedNow.current) {
			const created = createdKeys.current.get(id);
			if (ids.has(id) || created === undefined || created.shadowed) continue;
			const { name, discards } = created;
			awaited.current.set(id, { name, version: rowsVersion, discards });
		}
		for (const [id, { name, version, discards }] of awaited.current) {
			const saved = ids.has(savedRowId(name));
			if (saved && discards === discardsNow.current)
				followed.push(savedRowId(name));
			if (saved || ids.has(id) || version !== rowsVersion)
				awaited.current.delete(id);
		}
		setTicked((each) => {
			const kept = prune(each);
			const added = followed.filter((id) => !kept.includes(id));
			return added.length === 0 ? kept : [...kept, ...added];
		});
		setShownTicked(prune);
		const before = createdKeys.current;
		createdKeys.current = new Map(
			loadedRows.flatMap((row) => {
				if (
					row.id === undefined &&
					row.status !== "created" &&
					row.body.name === row.key
				)
					return [];
				const id = tickId(row);
				const name = row.body.name;
				const shadowed =
					row.saved === undefined && shadows(before.get(id), name, savedNames);
				return [
					[id, { name, shadowed, discards: discardsNow.current }] as const,
				];
			}),
		);
	}, [loadedRows, savedNames, rowsVersion]);
	const { savedSeries, draftSeries, series, removalsApply } = useTypeSeries({
		type,
		held: current?.held,
		record,
		network: network.data,
		versionId: current?.version,
	});
	const changedOnly = useChangedOnly(version);
	const changedKeys = useMemo(() => {
		const keys = seriesChangedNames(savedSeries, draftSeries, series);
		for (const row of draftRows)
			if (row.status !== undefined || row.changed.length > 0) keys.add(row.key);
		return keys;
	}, [savedSeries, draftSeries, series, draftRows]);
	// Undefined while it filters nothing, so an edit then leaves `keeps` as it is.
	const onlyChanged = changedOnly ? changedKeys : undefined;
	// `only` names saved names, so a row the draft renames stays shown.
	const keeps = useCallback(
		(row: DraftRow) =>
			(only.size === 0 || only.has(row.key)) &&
			(onlyChanged === undefined || onlyChanged.has(row.key)),
		[only, onlyChanged],
	);
	const fields = useMemo(
		() =>
			description.data === undefined
				? []
				: gridFields(description.data, bodies, series),
		[description.data, bodies, series],
	);
	const solved =
		(constraints ? network.data?.status : current?.outputs?.status) ===
		"succeeded";
	const globalResults = useGlobalConstraintResults({
		project,
		name,
		versionId: current?.version,
		solved,
		shown: type === GLOBAL_CONSTRAINTS,
	});
	const globals = type === GLOBAL_CONSTRAINTS ? globalResults : undefined;
	const constraintResults = useConstraintResults({
		project,
		name,
		versionId: current?.version,
		solved,
		shown: constraints,
		onOpenCells: (row, colId) => requestPanel({ cells: row, cellsFrom: colId }),
	});
	const results = globals ?? (constraints ? constraintResults : undefined);
	const {
		atRows,
		rowsNetwork,
		axis,
		axisError,
		outputSeries,
		shownSeries,
		shownFields,
		listed,
		visible,
		choose,
		reveal,
		countShown,
		outputValues,
		picker,
	} = useColumnViews({
		grid: "components",
		project,
		name,
		version,
		framework,
		type,
		description: description.data,
		typeItems,
		fields,
		rows: draftRows,
		bodies,
		series,
		versionId: current?.version,
		outputs: current?.outputs,
		ready: showsGrid,
		beside: results?.beside,
		enabled: !constraints,
	});
	const urlFilters = useUrlColumnFilters();
	const columnFilters = useColumnFilters({
		...urlFilters,
		fields: loaded ? shownFields : NO_FIELDS,
		rows: draftRows,
		series: shownSeries,
		outputs: outputValues,
		beside: results?.filterColumns,
	});
	const filtersRows =
		only.size > 0 || changedOnly || columnFilters.chips.length > 0;
	const { hidden } = columnFilters;
	const rowFilter = useCallback(
		(row: DraftRow) => keeps(row) && !hidden.has(tickId(row)),
		[keeps, hidden],
	);
	const [quickFiltered, setQuickFiltered] = useState<ReadonlySet<string>>();
	const onQuickFiltered = useCallback(
		(kept: ReadonlySet<string> | undefined) =>
			setQuickFiltered((was) =>
				was && kept && sameSet(was, kept) ? was : kept,
			),
		[],
	);
	const shownVersion = current?.version;
	// A failed refresh keeps the previous read's run, which may be an earlier solve's.
	const outputRun = atRows.isError
		? null
		: rowsNetwork === undefined
			? undefined
			: (rowsNetwork.results_run_id ?? null);
	const hoverCard = useMemo(
		(): SeriesHoverCardContext | undefined =>
			shownVersion === undefined
				? undefined
				: {
						project,
						network: name,
						version: shownVersion,
						earlier: version !== undefined,
						type,
						timesteps: axis,
						axisError,
						run: outputRun,
					},
		[shownVersion, project, name, version, type, axis, axisError, outputRun],
	);
	// Results sit beside a field, so only an export holding it waits.
	const allColumnsWait = results?.loading === true;
	const shownColumnsWait =
		results?.loading === true &&
		Object.keys(results.beside).some((field) => visible.has(field));
	// A field the grid has no column for is found, and marked, on the row's name.
	const columnOf = useCallback(
		(field: string | undefined) =>
			field !== undefined && fields.some((each) => each.name === field)
				? field
				: "name",
		[fields],
	);
	const marked = useMemo(() => {
		if (version !== undefined || record === undefined) return NO_REFUSALS;
		const found = held.filter(
			(each) => each.entry.type === type && holdsRefused(record, each),
		);
		return found.length === 0
			? NO_REFUSALS
			: found.map((each) => ({ ...each, field: columnOf(each.field) }));
	}, [held, version, record, type, columnOf]);
	// `record` changes on every draft write, but the grid rebuilds its columns for a new
	// array, so the previous one is kept while the marked refusals read the same.
	const signature = JSON.stringify(marked);
	const kept = useRef({ signature, refusals: marked });
	if (kept.current.signature !== signature) {
		kept.current = { signature, refusals: marked };
	}
	const refusals = kept.current.refusals;
	// Undefined until the type's fields have answered.
	const targetColumn =
		target === undefined || !loaded ? undefined : columnOf(target.field);
	// The cell about to take focus had a filter cleared for it.
	const clearedFilters = useRef(false);
	const seenTarget = useRef<typeof target>(undefined);
	useEffect(() => {
		if (
			target === undefined ||
			targetColumn === undefined ||
			target === seenTarget.current
		)
			return;
		seenTarget.current = target;
		// The grid's own effect has run, and may have set it, or have used the target.
		if (
			(quickFilter !== "" || target.unfiltered) &&
			useSaveVersion.getState().focus !== null
		)
			clearedFilters.current = true;
		clearSearch();
		if (targetColumn !== "name" && !visible.has(targetColumn))
			reveal(targetColumn);
	}, [target, targetColumn, visible, reveal, quickFilter, clearSearch]);
	const [addedFocus, setAddedFocus] = useState<{
		rowId: string;
		colId: string;
	}>();
	// Focus after a delete, placed once the grid holds the rows the delete left: on the
	// deleted row while it shows, else on the grid, else on Add.
	const [handOff, setHandOff] = useState<{ rowIds: readonly string[] }>();
	useEffect(() => {
		if (handOff === undefined) return;
		setHandOff(undefined);
		const shown = grid.current;
		const rowId = handOff.rowIds.find((each) => shown?.isShown(each));
		if (rowId !== undefined) setAddedFocus({ rowId, colId: "name" });
		else if (shown?.hasShownRows()) shown.focus();
		else addTrigger.current?.focus();
	}, [handOff]);
	const targetRow = draftRows.find((row) => row.key === target?.key);
	const targetId =
		targetRow !== undefined
			? tickId(targetRow)
			: target === undefined
				? undefined
				: savedRowId(target.key);
	const focusCell = useMemo(
		() =>
			target === undefined ||
			targetId === undefined ||
			targetColumn === undefined
				? addedFocus
				: { rowId: targetId, colId: targetColumn },
		[target, targetId, targetColumn, addedFocus],
	);
	const seriesLink = useCallback(
		(attribute: string) =>
			seriesPageLink(project, name, version ?? null, type, { attribute }),
		[project, name, version, type],
	);
	const onFocusCellUsed = () => {
		const cleared =
			clearedFilters.current ||
			(target !== undefined &&
				target !== seenTarget.current &&
				(quickFilter !== "" || target.unfiltered));
		clearedFilters.current = false;
		const shown =
			cleared &&
			draftRows.find((row) => tickId(row) === focusCell?.rowId)?.body.name;
		if (shown) toast.add({ title: t`Filters cleared to show ${shown}` });
		if (target === undefined) setAddedFocus(undefined);
		else useSaveVersion.getState().consumeFocus();
	};
	const base = current?.version;
	const queryClient = useQueryClient();
	// Whichever answered first is the one read again: rows read after another writer
	// moved the network are newer than it.
	const rowsNewer = behind && rows.dataUpdatedAt > network.dataUpdatedAt;
	// Each pair of versions read again once: the network can move on while the rows'
	// re-read is in flight, and the pair then differs again with `behind` still set.
	const behindPair = behind
		? JSON.stringify([rows.data?.version_id, networkVersion])
		: undefined;
	useEffect(() => {
		if (behindPair === undefined) return;
		void queryClient.invalidateQueries({
			queryKey: rowsNewer
				? networkOverviewQueryOptions(project, name).queryKey
				: componentRowsQueryOptions(project, name, type).queryKey,
			// The current network alone: a read at a version stays that version's.
			exact: rowsNewer,
		});
	}, [behindPair, rowsNewer, queryClient, project, name, type]);
	const deleting = useDeleteComponents({
		project,
		name,
		framework,
		type,
		base: constraints ? undefined : base,
		current: networkVersion,
		componentType,
		tokens: typeItems === undefined ? undefined : tokens,
		incoming,
		enabled: writes,
		onDeleted: (deleted) => {
			setTicked(NO_TICKS);
			awaited.current.clear();
			const opened = panelNow.current;
			if (
				opened?.series?.row.id !== undefined &&
				deleted.some(
					(key) => key.type === type && key.name === opened.series?.row.key,
				)
			)
				deletedOpened.current = opened.opened;
			if (focusMovedOn(deleting.opener())) return;
			const names = new Set(
				deleted.filter((key) => key.type === type).map((key) => key.name),
			);
			setHandOff({
				rowIds: draftRowsNow()
					.filter((row) => names.has(row.key))
					.map(tickId),
			});
		},
		onConfirmFailed: () => {
			if (!focusMovedOn(deleting.opener())) setHandOff({ rowIds: [] });
		},
	});
	const typeScope = useTypeEditScope({
		project,
		name,
		version,
		framework,
		type,
		fields: shownFields,
		rows: current,
	});
	const constraintScope = useConstraintEditScope({
		project,
		name,
		version,
		framework,
		base: constraints ? (networkVersion ?? undefined) : undefined,
		saved: constraints ? savedConstraints : undefined,
		fields: shownFields,
	});
	const editing = typeScope ?? constraintScope;
	const checkSource = useConstraintCheckSource({
		project,
		name,
		version,
		network: constraints ? network.data : undefined,
		rows: draftRows,
	});
	const expressionMarks = useConstraintMarks(
		editing === undefined ? undefined : checkSource,
	);
	const deleteRows = !writes
		? undefined
		: editing?.deleteRows === undefined
			? deleting.available
				? deleting.start
				: undefined
			: (chosen: DraftRow[]) => {
					editing.deleteRows?.(chosen);
					setTicked(NO_TICKS);
					setHandOff({ rowIds: chosen.map(tickId) });
				};
	const restoreRow = editing?.restoreRow ?? deleting.restore;
	const start = useStartingValues(editing);
	// Counts each change of scope and the page closing, so an add whose listings were
	// read across one writes nothing.
	const scopeGeneration = useRef(0);
	const scopeKey = useRef(editing?.key);
	useLayoutEffect(() => {
		if (scopeKey.current === editing?.key) return;
		scopeKey.current = editing?.key;
		scopeGeneration.current += 1;
	});
	useLayoutEffect(
		() => () => {
			scopeGeneration.current += 1;
		},
		[],
	);
	// A row carries its component type while the type list is read again.
	const noun = useMemo(() => {
		const kind = componentType || (items[0]?.component_type ?? "");
		return {
			one:
				typeNounOne(type) ??
				(singular(kind) ||
					t({
						message: "component",
						context: "a single component of an unknown type, inside a sentence",
					})),
			other: lower,
		};
	}, [type, componentType, items, lower, t]);
	const tickedRows = useMemo(() => {
		const shown = new Set(shownTicked);
		return draftRows.filter((row) => shown.has(tickId(row)));
	}, [draftRows, shownTicked]);
	const liveTicked = tickedRows.filter((row) => row.status !== "deleted");
	const liveRows = useMemo(
		() => draftRows.filter((row) => row.status !== "deleted").length,
		[draftRows],
	);
	// The heading counts what the draft leaves; the list beside it, the saved version.
	const shownCounts = useMemo(
		() =>
			current === undefined || version !== undefined
				? counts
				: { ...counts, [type]: liveRows },
		[counts, current, version, type, liveRows],
	);
	const exportTicked = () => {
		const handle = grid.current;
		if (handle === null) return;
		handle.exportCsv({
			fileName: `${type}-selected`,
			allColumns: false,
			onlySelected: true,
		});
		track("results_exported", {
			what: "grid_selection",
			table: tableOf(componentType),
		});
		toast.add({
			title: plural(liveTicked.length, {
				one: "Exported # selected row as CSV",
				other: "Exported # selected rows as CSV",
			}),
			type: "success",
		});
	};
	const deletedReferenceOf = useMemo(() => {
		if (draft === undefined || version !== undefined) return undefined;
		const deletedReference = deletedReferenceIn(tokens, draft);
		return (field: FieldDescription, row: DraftRow) =>
			deletedReference(field, row.body);
	}, [draft, version, tokens]);
	const glyphOf = (token: string) =>
		typeItems?.find((each) => each.url_token === token)?.display?.glyph ??
		"generic";
	// Clears what would hide the new row, and answers whether anything was set.
	const unhide = () => {
		clearSearch();
		if (only.size > 0)
			void navigate({
				to: ".",
				search: ({ only: _, ...rest }: Record<string, unknown>) => rest,
				// Past the panel's blocker, behind which it would land after the grid clears the
				// column filters and put them back.
				ignoreBlocker: true,
			});
		return quickFilter !== "" || only.size > 0;
	};
	// Only the Add menu changes what its main click remembers.
	const addRow = async (remember: boolean, from: AddFrom) => {
		if (editing === undefined) return;
		const cleared = unhide();
		const base = noun.one;
		const generation = scopeGeneration.current;
		const starting = await start();
		if (scopeGeneration.current !== generation) return;
		const added = editing.addRow(t`New ${base}`, starting);
		if (added === undefined) return;
		trackAdded(type, "row", 1, "components", from);
		if (remember) useAddWay.getState().setWay("row");
		clearedFilters.current = cleared;
		const row = draftRowsNow().find((each) => each.key === added);
		setAddedFocus({
			rowId: row === undefined ? savedRowId(added) : tickId(row),
			colId: "name",
		});
	};
	// Undefined while closed. `opened` counts each opening, so one reopened over
	// discarded input starts afresh.
	const [panel, setPanel] = useState<PanelRequest & { opened: number }>();
	const panelNow = useRef(panel);
	panelNow.current = panel;
	// The panel whose create this tab deleted, which no saved row of its name takes over.
	const deletedOpened = useRef<number>(undefined);
	const panelHeading = useId();
	// The cells shown close once their row has no cells to show, such as when the draft
	// changes it.
	const cellsRow = panel?.cells;
	const cellsLive =
		cellsRow === undefined
			? undefined
			: draftRows.find((row) => tickId(row) === tickId(cellsRow));
	const cellsResult =
		cellsLive === undefined ? undefined : constraintResults.resultOf(cellsLive);
	const cellsShown = cellsResult?.kind === "cells" ? cellsResult : undefined;
	const cellsCard = useRef<HTMLElement>(null);
	// The row whose closed cells held focus, which their card took with it.
	const [refocusCells, setRefocusCells] = useState<{
		row: DraftRow;
		colId: string;
	}>();
	if (cellsRow !== undefined && cellsShown === undefined) {
		if (cellsCard.current?.contains(document.activeElement))
			setRefocusCells({
				row: cellsRow,
				colId: panel?.cellsFrom ?? "result:value",
			});
		setPanel(undefined);
	}
	useEffect(() => {
		if (refocusCells === undefined) return;
		setRefocusCells(undefined);
		if (grid.current?.isShown(tickId(refocusCells.row)))
			setAddedFocus({
				rowId: tickId(refocusCells.row),
				colId: refocusCells.colId,
			});
		else grid.current?.focus();
	}, [refocusCells]);
	const cellsOpened = panel?.cells === undefined ? undefined : panel.opened;
	useEffect(() => {
		if (cellsOpened !== undefined) cellsCard.current?.focus();
	}, [cellsOpened]);
	const seriesCard = useRef<HTMLElement>(null);
	const formCard = useRef<HTMLElement>(null);
	const focusLeftForm = useRef(false);
	useEffect(() => {
		const track = (event: FocusEvent) => {
			focusLeftForm.current =
				formCard.current?.contains(event.target as Node) !== true;
		};
		document.addEventListener("focusin", track);
		return () => document.removeEventListener("focusin", track);
	}, []);
	const seriesOpened = panel?.series === undefined ? undefined : panel.opened;
	useEffect(() => {
		if (seriesOpened !== undefined) seriesCard.current?.focus();
	}, [seriesOpened]);
	const seriesRemoved = useCallback(
		(row: DraftRow, field: FieldDescription) =>
			removalsApply &&
			!field.is_output &&
			seriesAt(record?.seriesRemoved, {
				type,
				attribute: field.name,
				component: row.key,
			}) !== undefined,
		[record, type, removalsApply],
	);
	const opensSeries = useCallback(
		(row: DraftRow, field: FieldDescription) =>
			row.status !== "deleted" && !seriesRemoved(row, field),
		[seriesRemoved],
	);
	const openedRow = panel?.series?.row;
	// The name the draft renames the opened component to since the panel opened.
	const draftRename = draft?.entries
		.filter(
			(entry) =>
				entry.op === "update" &&
				entry.type === type &&
				entry.name === openedRow?.key,
		)
		.map(currentName)
		.find((each) => each !== openedRow?.key);
	// Kept through a save, which clears the draft that held the rename.
	const renamedWas = useRef<{ opened: number; name: string }>(undefined);
	if (panel !== undefined && draftRename !== undefined)
		renamedWas.current = { opened: panel.opened, name: draftRename };
	const renamedTo =
		panel !== undefined && renamedWas.current?.opened === panel.opened
			? renamedWas.current.name
			: undefined;
	// Whether the opened create shadowed a saved row of its name while it was held: if so,
	// the panel does not go over to that row once the create is gone.
	const createSeen = useRef<{
		opened: number;
		name: string;
		shadowed: boolean;
		discards: number;
	}>(undefined);
	const heldCreate =
		openedRow?.id === undefined
			? undefined
			: draftRows.find((each) => tickId(each) === tickId(openedRow));
	if (panel !== undefined && heldCreate !== undefined) {
		const name = heldCreate.body.name;
		const seen = createSeen.current;
		const shadowed = shadows(
			seen?.opened === panel.opened ? seen : undefined,
			name,
			savedNames,
		);
		if (
			seen?.opened !== panel.opened ||
			seen.name !== name ||
			seen.shadowed !== shadowed ||
			seen.discards !== discards
		)
			createSeen.current = { opened: panel.opened, name, shadowed, discards };
	}
	const createGone =
		panel?.series !== undefined &&
		openedRow?.id !== undefined &&
		heldCreate === undefined;
	// When the create went: the rows' version, which a newer read settles, and whether a
	// saved row of its name may take the panel over. Not one it shadowed, nor after this
	// tab's Discard or delete of it.
	const goneAt = useRef<{ opened: number; version?: string; follows: boolean }>(
		undefined,
	);
	if (heldCreate !== undefined) goneAt.current = undefined;
	if (
		panel !== undefined &&
		createGone &&
		goneAt.current?.opened !== panel.opened
	)
		goneAt.current = {
			opened: panel.opened,
			version: current?.version,
			follows:
				!(
					createSeen.current?.opened === panel.opened &&
					createSeen.current.shadowed
				) && deletedOpened.current !== panel.opened,
		};
	// A discard this tab stored after the create was last seen settles it too.
	const createUnfollowed =
		createGone &&
		goneAt.current?.opened === panel?.opened &&
		(!goneAt.current.follows ||
			createSeen.current?.opened !== panel?.opened ||
			createSeen.current.discards !== discards);
	// A saved rename re-keys the row under its new name.
	const liveSeriesRow =
		openedRow === undefined
			? undefined
			: (draftRows.find((each) => tickId(each) === tickId(openedRow)) ??
				draftRows.find(
					(each) =>
						each.status !== "deleted" &&
						each.key !== openedRow.key &&
						(each.key === openedRow.body.name || each.key === renamedTo),
				) ??
				// A saved create loses its draft id and keeps its name.
				draftRows.find(
					(each) =>
						createGone &&
						!createUnfollowed &&
						each.id === undefined &&
						each.status !== "deleted" &&
						each.key === openedRow.key,
				));
	if (
		panel?.series !== undefined &&
		liveSeriesRow !== undefined &&
		(tickId(liveSeriesRow) !== tickId(panel.series.row) ||
			// A rename typed after opening, which a save then re-keys. A save clears the
			// draft before its version lands, so a row no longer drafted keeps the name.
			(liveSeriesRow.status === "updated" &&
				liveSeriesRow.body.name !== panel.series.row.body.name) ||
			liveSeriesRow.key !== panel.series.row.key)
	)
		setPanel({ ...panel, series: { ...panel.series, row: liveSeriesRow } });
	const seriesRow = liveSeriesRow ?? openedRow;
	const seriesPending =
		createGone &&
		!createUnfollowed &&
		liveSeriesRow === undefined &&
		goneAt.current?.opened === panel?.opened &&
		goneAt.current?.version === current?.version;
	const openedKey = seriesRow?.key;
	const openedField = panel?.series?.field.name;
	const openedSeries = useMemo(
		() =>
			openedKey === undefined || openedField === undefined
				? undefined
				: { row: openedKey, field: openedField },
		[openedKey, openedField],
	);
	const back = panel?.back;
	const openings = useRef(0);
	const addTrigger = useRef<HTMLButtonElement>(null);
	const panelUnsaved = useRef(false);
	const [unsaved, setUnsaved] = useState(false);
	const onPanelUnsaved = useCallback((next: boolean) => {
		panelUnsaved.current = next;
		setUnsaved(next);
	}, []);
	// The draft store guards only the draft; the panel's input is the panel's.
	useBeforeUnload(unsaved);
	// The panel that would replace one holding input, while Discard your input? asks.
	const [asking, setAsking] = useState<{ next: PanelRequest | undefined }>();
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			panelUnsaved.current && current.pathname !== next.pathname,
		withResolver: true,
		enableBeforeUnload: false,
	});
	// A page that may no longer write has dropped the panel whose input this guarded,
	// so what waited on it goes ahead; a blocked navigation wins, as with Discard.
	const settleAsked = useEffectEvent(() => {
		onPanelUnsaved(false);
		if (blocker.status === "blocked") {
			setAsking(undefined);
			blocker.proceed();
		} else if (asking !== undefined) {
			setAsking(undefined);
			showPanel(asking.next);
		}
	});
	useEffect(() => {
		if (!writes) settleAsked();
	}, [writes]);
	// Off the address as typed, with no step in history, so Back does not reopen it.
	const takeOff = (keys: readonly string[]) => {
		const { pathname, search } = router.history.location;
		const kept = search
			.replace(/^\?/, "")
			.split("&")
			.filter(
				(part) =>
					part !== "" &&
					!keys.includes(decodeURIComponent(part.split("=")[0] ?? "")),
			)
			.join("&");
		// Past the panel's own blocker, which would make the change wait a turn and let a
		// second change read the address before the first.
		router.history.replace(
			kept === "" ? pathname : `${pathname}?${kept}`,
			undefined,
			{ ignoreBlocker: true },
		);
	};
	// An empty grid has no cell to take focus.
	const focusPastPanel = () => {
		if (shownRows === 0) addTrigger.current?.focus();
		else grid.current?.focus();
	};
	const toolbar = useRef<TypeCardHeaderHandle>(null);
	// The row filter's text when the last chip went and left focus there, until the grid
	// has rows to take it.
	const gridAwaits = useRef<string>(undefined);
	const focusPastChips = () => {
		if (grid.current?.hasShownRows()) {
			grid.current.focus();
			return;
		}
		gridAwaits.current = quickFilter;
		toolbar.current?.focusFilter();
	};
	// The button that calls it goes once rows show, so focus waits in the row filter.
	const clearFilters = () => {
		if (filtersRows)
			void navigate({
				to: ".",
				search: ({
					filter: _filter,
					only: _only,
					changed: _changed,
					...rest
				}: Record<string, unknown>) => rest,
				resetScroll: false,
				ignoreBlocker: true,
			});
		setQuickFilter("");
		gridAwaits.current = "";
		toolbar.current?.focusFilter();
	};
	const focusAwaitingGrid = () => {
		const awaits = gridAwaits.current;
		if (awaits === undefined || !grid.current?.hasShownRows()) return;
		gridAwaits.current = undefined;
		if (awaits === quickFilter && toolbar.current?.filterHasFocus())
			grid.current.focus();
	};
	const requested = useRef(0);
	const [addingSeries, setAddingSeries] = useState(false);
	const startSeries = (next: PanelRequest, token: number) => {
		const target = next.series;
		const latest =
			target && draftRows.find((each) => tickId(each) === tickId(target.row));
		const gone =
			target === undefined ||
			latest === undefined ||
			latest.status === "deleted" ||
			current === undefined;
		const held =
			!gone && stepsOf(series, target.field.name, latest.key) !== undefined;
		const value = gone
			? undefined
			: fallbackOf(target.field, latest.body[target.field.name]);
		const refusal = gone
			? current === undefined
				? t`The network is still loading.`
				: t`The component is no longer available.`
			: held
				? opensSeries(latest, target.field)
					? undefined
					: t`The component can no longer open this series.`
				: editing === undefined
					? t`This tab cannot edit the network right now.`
					: value === undefined
						? t`The field no longer has a value in the draft.`
						: !canStartSeries(target.field, latest)
							? t`The component can no longer take a series.`
							: axis === undefined
								? t`The network is still loading.`
								: axis.length === 0
									? t`The network has no time axis.`
									: undefined;
		// The form stays, with the reason, when it asked for a series the row cannot take.
		if (next.back !== undefined && refusal !== undefined) {
			toast.add({
				title: t`The series was not added`,
				description: refusal,
				type: "warning",
			});
			return;
		}
		// The other entry points close the panel for a row that is gone and leave it for
		// one that cannot take a series.
		if (!gone && refusal !== undefined) return;
		// An add from the form leaves it, with what was typed, until the add lands.
		if (next.back === undefined) {
			panelUnsaved.current = false;
			setPanel(undefined);
			focusPastPanel();
		}
		if (gone) return;
		if (next.back !== undefined && !held) setAddingSeries(true);
		const reveal = () => {
			if (requested.current === token)
				showPanel(
					{
						series: { row: latest, field: target.field },
						back: next.back,
					},
					false,
				);
		};
		if (held) {
			reveal();
			return;
		}
		// The refusal above leaves a series not yet held with a value and an axis.
		addSeries(
			project,
			name,
			current.version,
			{ type, attribute: target.field.name, component: latest.key },
			axis as string[],
			value as NonNullable<typeof value>,
			(outcome, skipped, reason, lost) => {
				setAddingSeries(false);
				const record = readDraftRecord(project, name);
				const at = {
					type,
					attribute: target.field.name,
					component: latest.key,
				};
				// What the draft holds, the refused edit left out.
				const held =
					seriesAt(record?.values, at) !== undefined ||
					seriesAt(record?.series, at) !== undefined;
				if (outcome === "stored" && held) {
					reveal();
					return;
				}
				if (outcome === "refused") {
					toast.add({
						title: t`The series was not added`,
						description: t`This browser would not store the draft, so the series was left out.`,
						type: "warning",
					});
					return;
				}
				// A taken-back edit settles "changed" too, so the toast follows the cause.
				const resting = seriesPart(record)?.baseVersion ?? record?.baseVersion;
				if (
					skipped ||
					reason === "version" ||
					reason === "axis" ||
					(outcome === "changed" &&
						resting !== undefined &&
						resting !== current.version)
				)
					toast.add({
						title: t`The series was not added`,
						description: t`The draft rests on another version or time axis. Save or discard it first.`,
						type: "warning",
					});
				else if (lost)
					toast.add({
						title: t`The series was not added`,
						description: t`The draft changed while it was added.`,
						type: "warning",
					});
				if (held && opensSeries(latest, target.field)) reveal();
			},
			createIdOf(readDraftRecord(project, name), type, latest.key),
		);
	};
	const showPanel = (
		next: PanelRequest | undefined,
		request = true,
		focus = true,
	) => {
		const token = request ? ++requested.current : requested.current;
		if (next?.add) {
			startSeries(next, token);
			return;
		}
		panelUnsaved.current = false;
		if (next === undefined) {
			if (askedToAdd) takeOff(["add"]);
			if (focus) focusPastPanel();
			setPanel(undefined);
			return;
		}
		openings.current += 1;
		setPanel({ ...next, opened: openings.current });
	};
	const samePanel = (next: PanelRequest | undefined) =>
		next !== undefined &&
		!next.add &&
		panel !== undefined &&
		next.series?.field.name === panel.series?.field.name &&
		(next.series === undefined ||
			(panel.series !== undefined &&
				tickId(next.series.row) === tickId(panel.series.row))) &&
		next.source?.mode === panel.source?.mode &&
		(next.source === undefined ||
			(panel.source !== undefined &&
				tickId(next.source.row) === tickId(panel.source.row))) &&
		(next.cells === undefined
			? panel.cells === undefined
			: panel.cells !== undefined &&
				tickId(next.cells) === tickId(panel.cells));
	const requestPanel = (next: PanelRequest | undefined) => {
		if (samePanel(next)) {
			if (next?.series !== undefined) seriesCard.current?.focus();
			if (next?.source !== undefined) {
				const field = next.source.field;
				const control =
					field === undefined
						? null
						: formCard.current?.querySelector<HTMLElement>(
								`#${CSS.escape(panelFieldId(field))}`,
							);
				(control ?? formCard.current)?.focus();
			}
			if (next?.cells !== undefined) {
				cellsCard.current?.focus();
				if (next.cellsFrom !== panel?.cellsFrom)
					setPanel((now) =>
						now === undefined || next.cellsFrom === undefined
							? now
							: { ...now, cellsFrom: next.cellsFrom },
					);
			}
			return;
		}
		if (panel !== undefined && panelUnsaved.current) setAsking({ next });
		else showPanel(next);
	};
	// Back to the chip that opened it while its cell shows; a focus request on a hidden
	// cell would clear filters to reveal it, or wait.
	const closeSeries = () => {
		const from = panel?.series;
		requestPanel(undefined);
		if (
			from !== undefined &&
			visible.has(from.field.name) &&
			shownFields.some((each) => each.name === from.field.name) &&
			grid.current?.isShown(tickId(liveSeriesRow ?? from.row)) === true
		)
			setAddedFocus({
				rowId: tickId(liveSeriesRow ?? from.row),
				colId: from.field.name,
			});
	};
	const closeCells = () => {
		const back = panel?.cells;
		requestPanel(undefined);
		if (back !== undefined && grid.current?.isShown(tickId(back)))
			setAddedFocus({
				rowId: tickId(back),
				colId: panel?.cellsFrom ?? "result:value",
			});
	};
	// The draft's rows now, which a write since the last render may have changed.
	const draftRowsNow = () =>
		constraints
			? keyedConstraintRows(
					constraintPart(readDraftRecord(project, name)),
					savedConstraints,
				)
			: withoutShadowed(
					overlayRows(
						readDraft(project, name),
						type,
						componentType,
						itemsNow.current,
					),
				);
	// Settled as the panel opens, so a form whose row the draft deletes meanwhile keeps
	// its input, and Apply says the row is gone.
	const [readOnlyAt, setReadOnlyAt] = useState<{
		opened: number;
		readOnly: boolean;
		because?: string;
	}>();
	// A constraint the draft cannot edit opens read only, saying why where it can.
	const readOnlyNow = (row: DraftRow) => {
		const because = clashOf(constraintsHeld, row);
		return {
			opened: panel?.opened ?? 0,
			readOnly:
				panel?.source?.mode === "view" ||
				because !== undefined ||
				editing === undefined ||
				row.status === "deleted",
			...(because !== undefined && { because }),
		};
	};
	const panelMode = ((): PanelMode => {
		const source = panel?.source;
		if (source === undefined) return { kind: "add" };
		if (source.mode === "duplicate") return { kind: "add", source: source.row };
		if (!constraints || panel === undefined)
			return { kind: "edit", row: source.row };
		const live =
			draftRows.find((each) => tickId(each) === tickId(source.row)) ??
			source.row;
		const opening =
			readOnlyAt?.opened === panel.opened ? readOnlyAt : readOnlyNow(live);
		if (opening.opened !== readOnlyAt?.opened) setReadOnlyAt(opening);
		if (!opening.readOnly)
			return {
				kind: "edit",
				row: source.row,
				...(source.field !== undefined && { from: source.field }),
			};
		return {
			kind: "view",
			row: live,
			...(opening.because !== undefined && { notes: [opening.because] }),
		};
	})();
	// A write can settle after the person has moved on, and focus and the filter then
	// stay where they put them. Focus on the body counts as the form's only while the
	// last control to take focus was the form's, as a submit that disables it leaves it.
	const focusInForm = () => {
		const at = document.activeElement;
		if (at !== null && formCard.current?.contains(at) === true) return true;
		return (at === null || at === document.body) && !focusLeftForm.current;
	};
	// A read-only constraint whose row leaves the list, as a save that drops a deleted
	// row does, closes; a form keeps its input, and Apply says the row is gone.
	const panelRow = panel?.source?.row;
	if (
		constraints &&
		panelMode.kind === "view" &&
		panelRow !== undefined &&
		!draftRows.some((row) => tickId(row) === tickId(panelRow))
	)
		setPanel(undefined);
	// Back to the expression of the row the panel opened on, while it shows.
	const closeConstraint = () => {
		const back = panel?.source?.row;
		showPanel(undefined);
		if (back !== undefined && grid.current?.isShown(tickId(back)))
			setAddedFocus({ rowId: tickId(back), colId: "expression" });
	};
	const retryRead = () => {
		if (network.isError) void network.refetch();
		// The series' version may have gone, and the rows read the current one.
		if (rows.isError || networkStuck || seriesIndex.isError) {
			void rows.refetch();
		}
		if (description.isError) void description.refetch();
		if (seriesIndex.isError) void seriesIndex.refetch();
	};
	const seriesField = panel?.series?.field;
	// A save that wrote nothing, or whose new version cannot be read, ends the wait.
	const [landing, setLanding] = useState<{ since: unknown; from?: string }>();
	if (saving && landing === undefined)
		setLanding({ since: wrote, from: current?.version });
	if (
		!saving &&
		landing !== undefined &&
		wrote !== landing.since &&
		(wrote?.version == null ||
			rows.isError ||
			network.isError ||
			seriesIndex.isError ||
			(current !== undefined &&
				(current.version !== landing.from ||
					current.version === wrote.version) &&
				current.version === networkVersion))
	)
		setLanding(undefined);
	const settling = saving || landing !== undefined || behind;
	// A save clears the draft before its version lands, which can take a column away for
	// a moment.
	const strayFilters = showsGrid && !settling && columnFilters.unknown > 0;
	const dropStrayFilters = useEffectEvent(() => columnFilters.dropUnknown());
	useEffect(() => {
		if (strayFilters) dropStrayFilters();
	}, [strayFilters]);
	const seriesGone =
		seriesField !== undefined &&
		seriesRow !== undefined &&
		current !== undefined &&
		(createUnfollowed ||
			seriesRemoved(seriesRow, seriesField) ||
			// An input's panel goes with a component the draft deletes.
			(!seriesField.is_output && seriesRow.status === "deleted") ||
			// A row the draft changes has no results of its own, so the grid drops its chip.
			(seriesField.is_output && seriesRow.status !== undefined) ||
			(!settling &&
				!seriesPending &&
				stepsOf(
					seriesField.is_output ? outputSeries : series,
					seriesField.name,
					seriesRow.key,
				) === undefined));
	const closeGone = useEffectEvent(() => {
		const held = seriesCard.current?.contains(document.activeElement) === true;
		setPanel(undefined);
		if (held) focusPastPanel();
	});
	useEffect(() => {
		if (seriesGone) closeGone();
	}, [seriesGone]);
	// The open panel's last scope, kept while a refresh takes `editing` away, so the
	// panel stays mounted and keeps its input.
	const [heldScope, setHeldScope] = useState<EditScope>();
	const panelScope =
		panel === undefined || !writes ? undefined : (editing ?? heldScope);
	if (panelScope !== heldScope) setHeldScope(panelScope);
	const appliedScope = useMemo(
		() => panelScope && trackingApplied(panelScope, "panel"),
		[panelScope],
	);
	const carriers = useQuery({
		...referenceRowsQueryOptions(project, name, "carriers", panelScope?.base),
		// Only a component's own panel colours its carrier.
		enabled:
			panelScope !== undefined &&
			panel?.series === undefined &&
			fields.some(namesCarrier),
	});
	const colours = useMemo(
		() => carrierColours(draft, carriers.data?.items ?? []),
		[carriers.data, draft],
	);
	const [askSeen, setAskSeen] = useState(false);
	if (askedToAdd !== askSeen) {
		setAskSeen(askedToAdd);
		if (askedToAdd && panel === undefined && writes) {
			openings.current += 1;
			setPanel({ opened: openings.current });
		}
	}
	useEffect(() => {
		if (askedToAdd && !writes) takeOff(["add"]);
	});
	const way = useAddWay((state) => state.way);
	const [importing, setImporting] = useState(false);
	const [dropped, setDropped] = useState<DroppedFiles>();
	// A series panel, a constraint's cells and a constraint opened to view read, though
	// a series panel's Back returns to the panel that edits; any other panel edits.
	const editsInPanel =
		panel !== undefined &&
		panel.series === undefined &&
		panel.cells === undefined &&
		panel.source?.mode !== "view";
	const backToEdit = panel?.series !== undefined && panel.back !== undefined;
	if (
		!writes &&
		(editsInPanel || backToEdit || importing || dropped !== undefined)
	) {
		if (editsInPanel && constraints && panel.source?.mode === "edit") {
			openings.current += 1;
			setPanel({
				...panel,
				opened: openings.current,
				source: { ...panel.source, mode: "view" },
			});
		} else if (editsInPanel) setPanel(undefined);
		else if (backToEdit) setPanel({ ...panel, back: undefined });
		setImporting(false);
		setDropped(undefined);
	}
	const canImport = showsGrid && description.data !== undefined;
	const canDrop = canImport && editing !== undefined;
	const networkFile = useNetworkFileDrop();
	useWindowDropHandler(
		!writes
			? undefined
			: {
					label: (
						<ComponentsPageDropLabel
							table={label}
							project={networkFile.guides ? project : undefined}
						/>
					),
					accept: [".csv"],
					onDrop: (drop) => {
						const has = (extension: string) =>
							drop.files.some((file) =>
								file.name.toLowerCase().endsWith(extension),
							);
						if (
							drop.entries.some((entry) => entry.isDirectory) ||
							(!has(".csv") && has(".nc"))
						) {
							networkFile.drop(drop);
							return;
						}
						if (!canDrop) {
							if (error) return;
							toast.add({
								title: t`Wait for the table to load, then drop the file again.`,
								type: "warning",
							});
							return;
						}
						setDropped({ files: drop.files });
						setImporting(true);
					},
				},
	);
	const openRow = (mode: PanelSource["mode"]) => (row: DraftRow) =>
		requestPanel({ source: { mode, row } });
	const onlyTicked = liveTicked.length === 1 ? liveTicked[0] : undefined;
	const addsRows = writes && editing !== undefined;
	const barUp = showsGrid && version === undefined && liveTicked.length > 0;
	const [bar, setBar] = useState<HTMLDivElement | null>(null);
	// Centred on the grid's card rather than the window, at its own width. It floats
	// above the panels' footers, so a panel needs no room for it.
	const [gridCard, setGridCard] = useState<HTMLElement | null>(null);
	const [barPlace, setBarPlace] = useState<{ centre: number; max: number }>();
	useLayoutEffect(() => {
		if (!barUp || gridCard === null) return;
		const place = () => {
			const at = gridCard.getBoundingClientRect();
			const room = document.documentElement.clientWidth;
			const half = (bar?.offsetWidth ?? 0) / 2;
			const centre = at.left + at.width / 2;
			setBarPlace({
				centre: Math.max(
					half + BAR_MARGIN,
					Math.min(centre, room - half - BAR_MARGIN),
				),
				max: room - 2 * BAR_MARGIN,
			});
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(gridCard);
		if (bar) observer.observe(bar);
		window.addEventListener("resize", place);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", place);
		};
	}, [barUp, gridCard, bar]);
	// Captured ahead of the grid, whose own Delete and Backspace clear the selected cells.
	const deleteTicked = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		const target = event.target as HTMLElement;
		if (
			(event.key !== "Delete" && event.key !== "Backspace") ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			!barUp ||
			// React passes on a key pressed in a popover opened from a header.
			!event.currentTarget.contains(target) ||
			target.tagName === "INPUT" ||
			target.tagName === "TEXTAREA" ||
			target.isContentEditable
		)
			return;
		event.preventDefault();
		event.stopPropagation();
		deleteRows?.(liveTicked);
	};
	useEffect(() => {
		if (editing === undefined) grid.current?.cancelEdit();
	}, [editing]);
	const shownRows = view?.count ?? liveRows;
	const narrowed = view?.filtered ?? false;
	const noneMatch =
		showsGrid && draftRows.length > 0 && narrowed && view?.none === true;
	const hidesRows = narrowed && shownRows < liveRows;
	const shownColumnCount = countShown(visible);
	const allColumnCount = countShown(
		new Set(shownFields.map((each) => each.name)),
	);
	const countsRow = useCallback(
		(row: DraftRow) =>
			keeps(row) &&
			(quickFiltered === undefined || quickFiltered.has(tickId(row))),
		[keeps, quickFiltered],
	);
	const checklists = useMemo<ColumnChecklistSource>(
		() => ({
			project,
			name,
			version: current?.version,
			earlier: version !== undefined,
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
			current?.version,
			version,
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
	const onlyCount = i18n.number(only.size);
	const exportCsv = (allColumns: boolean) =>
		exportShown(grid.current, {
			type,
			allColumns,
			shown: shownRows,
			total: liveRows,
			narrowed,
			lower,
			i18n,
			sent: constraints
				? { what: "constraints" }
				: { what: "grid", table: tableOf(componentType) },
		});

	return (
		<div {...region}>
			{full && (
				<FullViewBar
					project={project}
					name={name}
					tab={t`Components`}
					container={fullView}
					onExit={exitFull}
				/>
			)}
			{/* Always drawn, as a status that arrives with its text may go unread. */}
			<span role="status" className="sr-only">
				{noneMatch && t`No ${lower} match these filters`}
			</span>
			<div
				className={cn("flex min-h-0 flex-1 flex-col", full && "border-t p-3")}
			>
				<PopupContainer value={full ? fullView : undefined}>
					<GridBesidePanel
						panelKey={
							panel?.series !== undefined
								? "series"
								: panel?.cells !== undefined
									? "cells"
									: "component"
						}
						initial={
							panel?.series !== undefined
								? 400
								: panel?.cells !== undefined
									? 520
									: 360
						}
						onResized={(reset) =>
							trackSettled("panel_resized", {
								panel: "side_panel",
								reset: reset ? "yes" : "no",
							})
						}
						grid={
							<TypeCard
								ref={setGridCard}
								fill={full}
								aria-labelledby={title}
								aria-busy={!error && !loaded}
								onKeyDownCapture={deleteTicked}
							>
								<TypeCardHeader
									ref={toolbar}
									titleId={title}
									project={project}
									name={name}
									version={version}
									type={type}
									declared={typeItems ?? []}
									counts={shownCounts}
									{...(hidesRows && { shown: shownRows })}
									quickFilter={quickFilter}
									onQuickFilterChange={(text) => {
										searchCleared.current = false;
										setQuickFilter(text);
									}}
									listCovered={full}
									filterEnd={
										<>
											{version === undefined &&
												(changedKeys.size > 0 || changedOnly) && (
													<ChangedFilter
														count={changedKeys.size}
														pressed={changedOnly}
													/>
												)}
											{only.size > 0 && (
												<span className="flex h-7 min-w-0 items-center gap-1.5 rounded-full bg-accent ps-3 pe-1 text-sm @max-5xl/toolbar:ps-2">
													<ListFilterIcon
														aria-hidden
														className="hidden size-3.5 shrink-0 @max-5xl/toolbar:inline"
													/>
													<span className="truncate @max-5xl/toolbar:sr-only">
														{t`Only ${onlyCount} ${lower}`}
													</span>
													<span
														aria-hidden
														className="hidden tabular-nums @max-5xl/toolbar:inline"
													>
														{onlyCount}
													</span>
													<button
														type="button"
														aria-label={t`Show every row`}
														onClick={() =>
															void navigate({
																to: ".",
																search: ({
																	only: _,
																	...rest
																}: Record<string, unknown>) => rest,
															})
														}
														className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
													>
														<XIcon className="size-3" />
													</button>
												</span>
											)}
											<ColumnFilterChips
												chips={columnFilters.chips}
												onRemove={columnFilters.remove}
												onClear={columnFilters.clear}
												onEmptied={focusPastChips}
											/>
										</>
									}
								>
									{behind && !error && (
										<span className="text-sm text-muted-foreground">
											{t`Updating…`}
										</span>
									)}
									{!constraints && (
										<ColumnChooser
											views={{ ...picker, disabled: !showsGrid }}
											container={full ? fullView : undefined}
											fields={listed}
											visible={visible}
											disabled={!showsGrid}
											onChange={choose}
											onResetWidths={() => grid.current?.resetColumnWidths()}
										/>
									)}
									{!full && (
										<FullViewButton ref={fullViewTrigger} onEnter={enterFull} />
									)}
									<span
										aria-hidden
										className="h-5 w-px bg-border @max-sm/toolbar:hidden"
									/>
									{constraints ? (
										// No column is hidden, so the shown columns are all of them.
										<Button
											variant="ghost"
											disabled={!showsGrid || allColumnsWait}
											onClick={() => exportCsv(true)}
											title={t`Export`}
											className="@max-sm/toolbar:px-1.5"
										>
											<DownloadIcon />
											<span className="@max-3xl/toolbar:sr-only">{t`Export`}</span>
										</Button>
									) : (
										<ExportMenu
											shown={shownRows}
											total={liveRows}
											filtered={narrowed}
											shownColumns={shownColumnCount}
											allColumns={allColumnCount}
											disabled={!showsGrid || shownColumnsWait}
											allColumnsDisabled={allColumnsWait}
											onExport={exportCsv}
										/>
									)}
									{writes && (
										<AddMenu
											ref={addTrigger}
											noun={noun}
											disabled={!showsGrid || editing === undefined}
											onRepeat={
												way === "panel"
													? () => requestPanel({ from: "toolbar" })
													: () => addRow(true, "toolbar")
											}
											onAddRow={() => addRow(true, "menu")}
											onAddInPanel={() => requestPanel({ from: "menu" })}
											onImport={() => {
												setDropped(undefined);
												setImporting(true);
											}}
										/>
									)}
								</TypeCardHeader>
								{(version === undefined ||
									type === GLOBAL_CONSTRAINTS ||
									constraints) &&
									loaded && (
										<ResultsBanner
											project={project}
											name={name}
											type={type}
											current={current?.version}
											status={
												constraints
													? network.data?.status
													: current?.outputs?.status
											}
										/>
									)}
								{solved && results?.failure !== undefined && (
									<p
										role="alert"
										className="shrink-0 border-b px-4 py-2 text-sm text-destructive"
									>
										{results.failure.detail === undefined
											? t`Results could not be read.`
											: t`Results could not be read. ${results.failure.detail}`}
									</p>
								)}
								{error ? (
									<ReadFailed
										title={t`${label} could not be read`}
										error={error}
										onRetry={retryRead}
										className="items-center p-10 text-center"
									/>
								) : !loaded ? (
									<TypeCardSkeleton />
								) : (
									<ErrorBoundary
										fallback={(error, reset) => (
											<ErrorBoundaryFallback
												title={t`The ${lower} table could not be drawn`}
												hint={t`Your draft is kept. Try again, or pick another type on the left.`}
												error={error}
												onRetry={reset}
												className="p-10"
											/>
										)}
									>
										<ComponentGrid
											ref={grid}
											type={type}
											timesteps={axis}
											timestepsFailed={axisError !== undefined}
											label={label}
											seriesLink={seriesLink}
											fields={shownFields}
											visible={visible}
											rows={draftRows}
											series={shownSeries}
											draftSeries={draftSeries}
											editing={editing}
											refusals={refusals}
											ticked={ticked}
											onTickedChange={
												version === undefined ? setTicked : undefined
											}
											shownTicked={shownTicked}
											onShownTickedChange={
												version === undefined ? setShownTicked : undefined
											}
											noun={noun}
											onEditRow={openRow("edit")}
											onDuplicateRow={openRow("duplicate")}
											onDeleteRows={deleteRows}
											onRestoreRow={restoreRow}
											{...(constraints && {
												onOpenInForm: (row: DraftRow, field: string) =>
													requestPanel({
														source: {
															mode:
																editing === undefined ||
																row.status === "deleted"
																	? "view"
																	: "edit",
															row,
															field,
														},
													}),
											})}
											deletedReference={deletedReferenceOf}
											expressionMarks={expressionMarks}
											onOpenSeries={(row, field) =>
												requestPanel({ series: { row, field } })
											}
											seriesCard={hoverCard}
											onAddSeries={
												editing === undefined ||
												current === undefined ||
												!axis?.length
													? undefined
													: (row, field) =>
															requestPanel({
																series: { row, field },
																add: true,
															})
											}
											opensSeries={opensSeries}
											openedSeries={openedSeries}
											focusCell={focusCell}
											onFocusCellUsed={onFocusCellUsed}
											onFocusCellHidden={(rowId) => {
												const row = draftRows.find(
													(each) => tickId(each) === rowId,
												);
												if (row === undefined || !hidden.has(tickId(row)))
													return;
												clearedFilters.current = true;
												columnFilters.clear();
											}}
											checklists={checklists}
											onQuickFiltered={onQuickFiltered}
											outputs={outputValues}
											{...(results && {
												beside: results.beside,
												besideFields: results.besideFields,
											})}
											{...(globals && { nameNote: globals.nameNote })}
											quickFilter={quickFilter}
											searchCleared={searchCleared}
											rowFilter={filtersRows ? rowFilter : null}
											onShownChange={(count, filtered) => {
												onShownChange(count, filtered);
												focusAwaitingGrid();
											}}
											noMatch={
												<NoMatchingRows
													lower={lower}
													columns={columnFilters.chips
														.filter(
															({ key }) =>
																!columnFilters.columns.get(key)?.unread,
														)
														.map((chip) => chip.label)}
													others={[
														...(quickFilter === "" ? [] : [t`the search`]),
														...(changedOnly ? [t`Changed`] : []),
														...(only.size > 0 ? [t`Only`] : []),
													]}
													// Every row may be struck, and a filter hides those too.
													total={liveRows || draftRows.length}
													onClear={clearFilters}
												/>
											}
											noRows={
												addsRows ? undefined : !summary?.description ? null : (
													<p className="mx-auto max-w-110 px-6 py-14 text-center text-muted-foreground">
														{summary.description}
													</p>
												)
											}
											foot={
												addsRows ? (
													<AddRow
														noun={noun}
														onAdd={() => addRow(false, "footer")}
													/>
												) : undefined
											}
											clearOf={barUp ? bar : undefined}
											shrinkToRows={!full}
										/>
									</ErrorBoundary>
								)}
								{showsGrid && version === undefined && (
									<SelectionBar
										ref={setBar}
										// Above the grid's foot and scrollbar, which stay put while it is up.
										className="bottom-18"
										style={
											barPlace === undefined
												? undefined
												: {
														left: barPlace.centre,
														right: "auto",
														translate: "-50% 0",
														maxWidth: barPlace.max,
													}
										}
										count={liveTicked.length}
										onClear={() => {
											setTicked(NO_TICKS);
											awaited.current.clear();
											grid.current?.focus();
										}}
									>
										{writes && (
											<>
												<SelectionBarAction
													disabled={
														onlyTicked === undefined || editing === undefined
													}
													onClick={() => {
														if (onlyTicked !== undefined)
															openRow("edit")(onlyTicked);
													}}
												>
													<PencilIcon />
													{t`Edit`}
												</SelectionBarAction>
												<SelectionBarAction
													disabled={
														onlyTicked === undefined || editing === undefined
													}
													onClick={() => {
														if (onlyTicked !== undefined)
															openRow("duplicate")(onlyTicked);
													}}
												>
													<CopyIcon />
													{t`Duplicate`}
												</SelectionBarAction>
											</>
										)}
										<SelectionBarAction
											disabled={shownColumnsWait}
											onClick={exportTicked}
										>
											<DownloadIcon />
											{t`Export`}
										</SelectionBarAction>
										{writes && (
											<SelectionBarAction
												variant="destructive"
												disabled={
													liveTicked.length === 0 ||
													deleteRows === undefined ||
													editing === undefined
												}
												aria-busy={deleting.reading}
												onClick={() => deleteRows?.(liveTicked)}
											>
												{deleting.reading ? (
													<Loader2Icon className="animate-spin" />
												) : (
													<Trash2Icon />
												)}
												{t`Delete`}
											</SelectionBarAction>
										)}
									</SelectionBar>
								)}
							</TypeCard>
						}
						panel={
							(panel?.series !== undefined &&
								loaded &&
								description.data !== undefined &&
								current !== undefined && (
									<Card
										ref={seriesCard}
										tabIndex={-1}
										aria-labelledby={panelHeading}
										onKeyDown={(event) => {
											if (
												event.key !== "Escape" ||
												event.defaultPrevented ||
												inGridPopup(event.target)
											)
												return;
											event.preventDefault();
											closeSeries();
										}}
										className={cn(
											"max-h-1/2 min-h-0 w-full shrink-0 outline-none md:max-h-none",
											barUp && "max-md:pb-28",
										)}
									>
										<SeriesPanel
											key={panel.opened}
											project={project}
											network={name}
											version={current.version}
											earlier={version !== undefined}
											description={description.data}
											field={panel.series.field}
											row={seriesRow ?? panel.series.row}
											savedSteps={stepsOf(
												panel.series.field.is_output
													? outputSeries
													: savedSeries,
												panel.series.field.name,
												(seriesRow ?? panel.series.row).key,
											)}
											timesteps={
												rowsNetwork === undefined
													? undefined
													: (rowsNetwork.timesteps ?? NO_TIMESTEPS)
											}
											axisError={
												rowsNetwork === undefined && atRows.isError
													? atRows.error
													: undefined
											}
											onAxisRetry={() => void atRows.refetch()}
											landing={landing !== undefined || seriesPending}
											pageError={error ?? undefined}
											onPageRetry={retryRead}
											runId={outputRun}
											headingId={panelHeading}
											onClose={closeSeries}
											onBack={
												back === undefined
													? undefined
													: () =>
															requestPanel({
																source: { ...back, row: seriesRow ?? back.row },
															})
											}
										/>
									</Card>
								)) ||
							(cellsShown !== undefined &&
								cellsLive !== undefined &&
								panel !== undefined && (
									<Card
										ref={cellsCard}
										tabIndex={-1}
										aria-labelledby={panelHeading}
										className={cn(
											"max-h-1/2 min-h-0 w-full shrink-0 outline-none md:max-h-none",
											barUp && "max-md:pb-28",
										)}
										onKeyDown={(event) => {
											if (
												event.key !== "Escape" ||
												event.defaultPrevented ||
												inGridPopup(event.target)
											)
												return;
											event.preventDefault();
											closeCells();
										}}
									>
										<ConstraintCellsPanel
											key={panel.opened}
											network={name}
											row={cellsLive}
											result={cellsShown}
											headingId={panelHeading}
											onClose={closeCells}
										/>
									</Card>
								)) ||
							(panel !== undefined &&
								panel.series === undefined &&
								panel.cells === undefined &&
								(panelMode.kind === "view" || panelScope !== undefined) &&
								(!constraints || checkSource !== undefined) &&
								loaded && (
									<Card
										ref={formCard}
										tabIndex={-1}
										aria-labelledby={
											panelMode.kind === "view" ? panelHeading : undefined
										}
										className={cn(
											"max-h-1/2 min-h-0 w-full shrink-0 md:max-h-none",
											barUp && "max-md:pb-28",
										)}
										onKeyDown={(event) => {
											if (
												panelMode.kind !== "view" ||
												event.key !== "Escape" ||
												event.defaultPrevented
											)
												return;
											event.preventDefault();
											closeConstraint();
										}}
									>
										<ConstraintCheckContext value={checkSource}>
											<ComponentPanel
												key={panel.opened}
												mode={panelMode}
												onClose={closeConstraint}
												description={description.data}
												fields={fields}
												series={series}
												shownColumns={visible}
												colours={colours}
												headingId={panelHeading}
												editing={appliedScope}
												seriesAxis={axis?.length ? axis : undefined}
												axisReading={
													rowsNetwork === undefined && !atRows.isError
												}
												axisError={axisError}
												onAxisRetry={() => void atRows.refetch()}
												onOpenSeries={(row, field) =>
													requestPanel({
														series: { row, field },
														back: { mode: "edit", row },
													})
												}
												onAddSeries={
													editing === undefined ||
													current === undefined ||
													!axis?.length
														? undefined
														: (row, field) =>
																requestPanel({
																	series: { row, field },
																	add: true,
																	back: { mode: "edit", row },
																})
												}
												addingSeries={addingSeries}
												writable={editing !== undefined}
												noun={noun}
												add={
													panelScope === undefined
														? undefined
														: async (bodies, withSeries) => {
																const landed =
																	panel.source === undefined
																		? useAddWay.getState().begin("panel")
																		: undefined;
																const outcome = await panelScope.addComponents(
																	bodies,
																	withSeries,
																);
																if (outcome === "stored")
																	trackAdded(
																		type,
																		panel.source?.mode === "duplicate"
																			? "duplicate"
																			: "panel",
																		bodies.length,
																		"components",
																		panel.from,
																	);
																if (
																	outcome === "stored" ||
																	outcome === "refused"
																)
																	landed?.();
																return outcome;
															}
												}
												liveRow={(row) =>
													draftRowsNow().find(
														(each) => tickId(each) === tickId(row),
													)
												}
												onAdded={(names, mounted) => {
													if (!mounted || !focusInForm()) return;
													const cleared = quickFilter !== "" || only.size > 0;
													setQuickFilter("");
													// One history step for both, so neither undoes the other.
													if (askedToAdd) takeOff(["add", "only"]);
													else unhide();
													const [first] = names;
													const row =
														first === undefined
															? undefined
															: draftRowsNow().find(
																	(each) =>
																		(!constraints ||
																			each.status === "created") &&
																		each.body.name === first,
																);
													const added =
														row !== undefined
															? tickId(row)
															: first === undefined
																? undefined
																: savedRowId(first);
													if (added !== undefined) {
														clearedFilters.current = cleared;
														setAddedFocus({ rowId: added, colId: "name" });
													}
												}}
												onUnsavedChange={onPanelUnsaved}
												onDone={() => showPanel(undefined, true, focusInForm())}
												onCancel={() => requestPanel(undefined)}
											/>
										</ConstraintCheckContext>
									</Card>
								))
						}
					/>
					<DeleteDialog
						plan={deleting.plan}
						noun={noun}
						glyphOf={glyphOf}
						onConfirm={() => {
							confirmed.current = true;
							deleting.confirm();
						}}
						onCancel={deleting.cancel}
						finalFocus={() => {
							const handedOn = confirmed.current;
							confirmed.current = false;
							if (handedOn) return false;
							const opener = deleting.opener();
							if (
								opener?.isConnected &&
								!(opener as HTMLButtonElement).disabled
							)
								opener.focus();
							else setHandOff({ rowIds: [] });
							return false;
						}}
					/>
					{canImport && description.data !== undefined && (
						<ImportDialog
							open={importing}
							dropped={dropped}
							onOpenChange={setImporting}
							editing={editing}
							description={description.data}
							rows={draftRows}
							series={series}
							noun={noun}
							expressionCheck={constraints ? checkSource : undefined}
						/>
					)}
					<DiscardDialog
						open={asking !== undefined || blocker.status === "blocked"}
						onKeep={() => {
							setAsking(undefined);
							blocker.reset?.();
						}}
						onDiscard={() => {
							if (blocker.status === "blocked") {
								panelUnsaved.current = false;
								blocker.proceed();
							} else if (asking !== undefined) showPanel(asking.next);
							setAsking(undefined);
						}}
					/>
				</PopupContainer>
			</div>
		</div>
	);
}

export function ComponentsPageDropLabel({
	table,
	project,
}: {
	table: string;
	project: string | undefined;
}) {
	const { t } = useLingui();
	return (
		<>
			<WindowDropTitle>{t`Drop to import`}</WindowDropTitle>
			<div className="mt-1 flex flex-col gap-2.5">
				<WindowDropLine className="gap-2.5">
					<WindowDropKind>{t`.csv`}</WindowDropKind>
					{t`adds rows to this ${table} table`}
				</WindowDropLine>
				{project !== undefined && (
					<WindowDropLine className="gap-2.5">
						<WindowDropKind>{t`.nc`}</WindowDropKind>
						{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
						<Trans>
							becomes a new network in <WindowDropTag>{project}</WindowDropTag>
						</Trans>
						{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
					</WindowDropLine>
				)}
			</div>
		</>
	);
}
