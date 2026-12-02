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
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type CSSProperties,
	useCallback,
	useEffect,
	useEffectEvent,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { type DataGridHandle, inGridPopup } from "@/components/data-grid";
import { PopupContainer } from "@/components/popup-container";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { TooltipButton } from "@/components/tooltip-button";
import { ComponentPanel } from "@/features/component-panel/component-panel";
import { DiscardDialog } from "@/features/component-panel/discard-dialog";
import { namesCarrier } from "@/features/component-panel/panel-fields";
import { useBeforeUnload } from "@/features/component-panel/use-before-unload";
import { AddMenu } from "@/features/components/add-menu";
import { AddRow } from "@/features/components/add-row";
import { ColumnChooser } from "@/features/components/column-chooser";
import {
	COLUMN_VIEWS,
	identityColumns,
	isIdentity,
	matchingViews,
	mayOffer,
	savedColumns,
	savedViewId,
	viewColumns,
} from "@/features/components/column-views";
import { ComponentGrid } from "@/features/components/component-grid";
import { DeleteDialog } from "@/features/components/delete-dialog";
import { ExportMenu } from "@/features/components/export-menu";
import { GridBesidePanel } from "@/features/components/grid-beside-panel";
import {
	type DroppedFiles,
	ImportDialog,
} from "@/features/components/import-dialog";
import { ResultsBanner } from "@/features/components/results-banner";
import {
	TypeCard,
	TypeCardHeader,
	TypeCardSkeleton,
} from "@/features/components/type-card";
import { TypeList } from "@/features/components/type-list";
import { useAddWay } from "@/features/components/use-add-way";
import { useColumnChoice } from "@/features/components/use-column-choice";
import { useDeleteComponents } from "@/features/components/use-delete-components";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	deleteView,
	renameView,
	type SavedView,
	saveView,
	useTypeViews,
} from "@/features/components/use-saved-views";
import { useStatisticFields } from "@/features/components/use-statistic-fields";
import { useStatisticValues } from "@/features/components/use-statistic-values";
import { useTypeEditScope } from "@/features/components/use-type-edit-scope";
import { useTypeList } from "@/features/components/use-type-list";
import { useTypeReferences } from "@/features/components/use-type-references";
import {
	canStartSeries,
	carrierColours,
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	customColumn,
	defaultColumns,
	defaultOutputs,
	deletedReferenceIn,
	draftOnlySeries,
	exportShown,
	familyMember,
	gridFields,
	inDeclaredOrder,
	isResultColumn,
	isStatisticName,
	outputKeysOf,
	outputSeriesOf,
	outputValuesBeside,
	readOnlyNames,
	referenceFields,
	referenceRowsQueryOptions,
	statisticKind,
	stepsOf,
	type TypeSeries,
	tableOf,
	tickId,
	withOutputs,
	withoutRemoved,
	withSeries,
	withStatistics,
} from "@/features/components/utils";
import { type PickedView, ViewPicker } from "@/features/components/view-picker";
import {
	CUSTOM_CONSTRAINTS,
	GLOBAL_CONSTRAINTS,
} from "@/features/constraints/constants";
import { CustomConstraints } from "@/features/constraints/custom-constraints";
import { useGlobalConstraintResults } from "@/features/constraints/use-global-constraint-results";
import {
	currentName,
	type DraftRow,
	findEntry,
	overlayRows,
	sameValue,
} from "@/features/drafts/draft";
import {
	type DraftRecord,
	sameArray,
	seriesPart,
} from "@/features/drafts/record";
import {
	axisCompatible,
	axisFingerprint,
	fallbackOf,
	seriesAt,
	seriesPartAt,
} from "@/features/drafts/series-draft";
import {
	createIdOf,
	draftKey,
	readDraft,
	readDraftRecord,
} from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { inPlaceDialogClass } from "@/features/drafts/use-save-shortcut";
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
import { addSeries } from "@/features/series/add-series";
import type { SeriesCardContext } from "@/features/series/series-hover-card";
import { SeriesPanel } from "@/features/series/series-panel";
import { seriesPageLink } from "@/features/shell/tab-links";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import {
	WindowDropKind,
	WindowDropLine,
	WindowDropTag,
	WindowDropTitle,
} from "@/features/shell/window-drop";
import { trapTab } from "@/lib/trap-tab";
import { cn } from "@/lib/utils";
import { Card } from "@/ui/card";
import {
	CopyIcon,
	DownloadIcon,
	Loader2Icon,
	Maximize2Icon,
	Minimize2Icon,
	PencilIcon,
	Trash2Icon,
	XIcon,
} from "@/ui/icons";
import { toast, useToastContainer } from "@/ui/toast";

const NO_SERIES: TypeSeries = {};
const NO_ROWS: ComponentBody[] = [];
const NO_REFUSALS: readonly BatchRefusal[] = [];
const NO_TICKS: string[] = [];
const NO_TIMESTEPS: readonly string[] = [];
const NO_COLUMNS: ReadonlySet<string> = new Set();

const NO_VIEWS: readonly SavedView[] = [];

interface OfferedView {
	view: PickedView;
	columns: ReadonlySet<string> | undefined;
	// Why it cannot be picked; undefined where it can.
	reason: string | undefined;
}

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
	mode: "duplicate" | "edit";
	row: DraftRow;
}

interface SeriesSource {
	row: DraftRow;
	field: FieldDescription;
}

interface PanelRequest {
	source?: PanelSource;
	series?: SeriesSource;
	// The panel a series panel opened from, which Back shows again.
	back?: PanelSource;
	// Starts the series in the draft, from the data as it stands once the switch is
	// accepted, and opens the panel when that is stored.
	add?: boolean;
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
				{type === CUSTOM_CONSTRAINTS ? (
					<CustomConstraints
						key={`${project}/${name}/${version ?? ""}`}
						project={project}
						name={name}
						version={version}
					/>
				) : (
					<ComponentsPageCard
						key={`${project}/${name}/${version ?? ""}/${type}`}
						project={project}
						name={name}
						version={version}
						type={type}
					/>
				)}
			</div>
		</div>
	);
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
	const [full, setFull] = useState(false);
	const fullView = useRef<HTMLDivElement>(null);
	useToastContainer(full ? fullView : undefined);
	useEffect(() => {
		if (!full) return;
		// Tab stays in the full view, which covers the page. An Escape a form, a menu, a
		// dialog, a field or a grid's popup takes is theirs; a search box takes one only
		// to clear its text, and says so by preventing its default.
		const keys = (event: KeyboardEvent) => {
			const region = fullView.current;
			if (event.key === "Tab" && region !== null) trapTab(region, event);
			const owner =
				event.target instanceof Element
					? event.target.closest(
							'form, [role="menu"], [role="dialog"], input:not([type="checkbox"]):not([type="radio"]):not([type="search"]), textarea',
						)
					: null;
			const taken =
				inGridPopup(event.target) || (owner !== null && owner !== region);
			// The grid takes its keys after the document hears them, so this waits for it.
			if (event.key === "Escape" && !taken)
				setTimeout(() => {
					if (!event.defaultPrevented) setFull(false);
				});
		};
		document.addEventListener("keydown", keys);
		return () => document.removeEventListener("keydown", keys);
	}, [full]);
	const [ticked, setTicked] = useState(NO_TICKS);
	const [shownTicked, setShownTicked] = useState(NO_TICKS);
	const [view, setView] = useState<{ count: number; filtered: boolean }>();
	const onShownChange = useCallback(
		(count: number, filtered: boolean) =>
			setView((was) =>
				was?.count === count && was.filtered === filtered
					? was
					: { count, filtered },
			),
		[],
	);
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const framework = network.data?.framework ?? "";
	const networkVersion = network.data?.version_id;
	const { typeItems, componentType, description, tokens, incoming } =
		useTypeReferences(framework, type);
	const rows = useQuery(
		componentRowsQueryOptions(project, name, type, version),
	);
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
	// `only` names saved names, so a row the draft renames stays shown.
	const rowFilter = useCallback((row: DraftRow) => only.has(row.key), [only]);
	const counts = network.data?.component_counts ?? {};
	const summary = typeItems?.find((each) => each.url_token === type);
	const label = typeLabel(type);
	const lower = typeNoun(type);
	// A read that failed again after it once answered keeps what it answered.
	const error =
		(rows.data === undefined && rows.error) ||
		(description.data === undefined && description.error) ||
		(seriesIndex.data === undefined && seriesIndex.error) ||
		(behind && rows.isError && rows.error) ||
		(networkStuck && network.error) ||
		null;
	// Rows and the series read at their version, kept while a newer pair is read so the
	// grid keeps its sort, filters and widths; never one version's rows with another's
	// series.
	const fresh =
		rows.data !== undefined && seriesIndex.data !== undefined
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
		version === undefined &&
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
	const draftRows = useMemo(
		() => overlayRows(draft, type, componentType, items, references),
		[draft, type, componentType, items, references],
	);
	const drafted = useMemo(
		() =>
			new Set(
				draftRows.flatMap((row) => (row.status === undefined ? [] : [row.key])),
			),
		[draftRows],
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
	// name. The draft can clear before the refetch lands, so the name is held until it
	// appears or the rows refresh.
	const createdKeys = useRef(new Map<string, string>());
	const awaited = useRef(
		new Map<string, { name: string; rows: typeof items }>(),
	);
	const tickedNow = useRef(ticked);
	tickedNow.current = ticked;
	const loadedRows = current === undefined ? undefined : draftRows;
	useEffect(() => {
		if (loadedRows === undefined) return;
		const ids = new Set(loadedRows.map(tickId));
		const prune = (each: string[]) => {
			const kept = each.filter((id) => ids.has(id));
			return kept.length === each.length ? each : kept;
		};
		const followed: string[] = [];
		for (const id of tickedNow.current) {
			const name = createdKeys.current.get(id);
			if (ids.has(id) || name === undefined) continue;
			if (ids.has(name)) followed.push(name);
			else awaited.current.set(id, { name, rows: items });
		}
		for (const [id, { name, rows }] of awaited.current) {
			if (ids.has(name)) followed.push(name);
			if (ids.has(name) || rows !== items) awaited.current.delete(id);
		}
		setTicked((each) => {
			const kept = prune(each);
			const added = followed.filter((id) => !kept.includes(id));
			return added.length === 0 ? kept : [...kept, ...added];
		});
		setShownTicked(prune);
		createdKeys.current = new Map(
			loadedRows.flatMap((row) =>
				row.id === undefined &&
				row.status !== "created" &&
				row.body.name === row.key
					? []
					: [[tickId(row), row.body.name] as const],
			),
		);
	}, [loadedRows, items]);
	const indexed = current?.held;
	const savedSeries =
		indexed !== undefined && Object.hasOwn(indexed, type)
			? (indexed[type] ?? NO_SERIES)
			: NO_SERIES;
	const recordSeries = seriesPart(record);
	// The network's axis counts a series only where the series part rests on its version.
	const timesteps =
		network.data !== undefined &&
		network.data.version_id === recordSeries?.baseVersion
			? network.data.timesteps?.length
			: undefined;
	const shownAxis = network.data?.timesteps;
	// A removal is laid over the series only where the series part rests on the shown
	// version and axis.
	const removalsApply =
		networkVersion !== undefined &&
		(recordSeries?.baseVersion ?? record?.baseVersion ?? networkVersion) ===
			networkVersion &&
		(recordSeries?.baseAxis === undefined ||
			shownAxis === undefined ||
			axisCompatible(recordSeries.baseAxis, axisFingerprint(shownAxis)));
	const draftSeries = useMemo(
		() => draftOnlySeries(savedSeries, recordSeries, type, timesteps),
		[savedSeries, recordSeries, type, timesteps],
	);
	const series = useMemo(
		() =>
			withoutRemoved(
				withSeries(savedSeries, draftSeries),
				removalsApply
					? seriesPartAt(recordSeries, current?.version ?? "", undefined)
					: undefined,
				type,
			),
		[
			savedSeries,
			draftSeries,
			recordSeries,
			removalsApply,
			current?.version,
			type,
		],
	);
	const fields = useMemo(
		() =>
			description.data === undefined
				? []
				: gridFields(description.data, bodies, series),
		[description.data, bodies, series],
	);
	const solved = current?.outputs?.status === "succeeded";
	const outputValues = useMemo(
		() => outputValuesBeside(current?.outputs, drafted),
		[current?.outputs, drafted],
	);
	const outputSeries = useMemo(
		() => outputSeriesOf(current?.outputs),
		[current?.outputs],
	);
	const outputKeys = useMemo(
		() => outputKeysOf(current?.outputs),
		[current?.outputs],
	);
	// The network read at the rows' version, so its run and its custom statistics are
	// theirs; the last one stays listed while the next version's is read.
	const atRowsOptions = networkOverviewQueryOptions(
		project,
		name,
		current?.version,
	);
	const atRows = useQuery({
		...atRowsOptions,
		// Its own cache entry beside the current version, whose save reads it fresh.
		queryKey:
			version === undefined
				? [...atRowsOptions.queryKey, "statistics"]
				: atRowsOptions.queryKey,
		enabled: current !== undefined,
	});
	const [listedFrom, setListedFrom] = useState(atRows.data);
	if (atRows.data !== undefined && atRows.data !== listedFrom)
		setListedFrom(atRows.data);
	const statisticSource =
		atRows.data !== undefined && atRows.data.version_id === current?.version
			? atRows.data
			: undefined;
	const axis = statisticSource?.timesteps ?? undefined;
	const axisError =
		statisticSource === undefined && atRows.isError ? atRows.error : undefined;
	const shownVersion = current?.version;
	const hoverCard = useMemo(
		(): SeriesCardContext | undefined =>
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
					},
		[shownVersion, project, name, version, type, axis, axisError],
	);
	const globalResults = useGlobalConstraintResults({
		project,
		name,
		versionId: current?.version,
		solved,
		shown: type === GLOBAL_CONSTRAINTS,
	});
	const globals = type === GLOBAL_CONSTRAINTS ? globalResults : undefined;
	const {
		fields: statisticFields,
		measuresKnown,
		measuresOff,
		measuresFailed,
		probe,
	} = useStatisticFields(
		framework,
		componentType,
		listedFrom?.derived_values,
		solved,
	);
	const withResults = useMemo(
		() =>
			description.data === undefined
				? []
				: [
						...withOutputs(description.data, fields, outputKeys),
						...statisticFields,
					],
		[description.data, fields, outputKeys, statisticFields],
	);
	const shownFields = solved ? withResults : fields;
	const shownSeries = useMemo(
		() => ({ ...outputSeries, ...series }),
		[outputSeries, series],
	);
	const listed = useMemo(
		() =>
			description.data === undefined
				? []
				: [
						...inDeclaredOrder(
							description.data,
							shownFields.filter((each) => !isStatisticName(each.name)),
						),
						...shownFields.filter((each) => isStatisticName(each.name)),
					],
		[description.data, shownFields],
	);
	const defaults = useMemo(() => {
		const inputs = defaultColumns(fields, bodies, series);
		return solved && description.data !== undefined
			? new Set([
					...inputs,
					...defaultOutputs(description.data, withResults, inputs),
				])
			: inputs;
	}, [fields, bodies, series, solved, description.data, withResults]);
	const outputNames = useMemo(
		() =>
			new Set(
				withResults.filter((each) => each.is_output).map((each) => each.name),
			),
		[withResults],
	);
	const pinned = useMemo(
		() =>
			new Set(
				fields
					.filter((each) => each.required === true)
					.map((each) => each.name),
			),
		[fields],
	);
	const identity = useMemo(
		() => identityColumns(fields, typeItems ?? []),
		[fields, typeItems],
	);
	const listedNames = useMemo(
		() => new Set(shownFields.map((each) => each.name)),
		[shownFields],
	);
	const [visible, choose, reveal, chosen, storedChoice] = useColumnChoice(
		framework,
		type,
		defaults,
		pinned,
		// `outputNames` lists the outputs only once the description is in.
		{
			names: outputNames,
			known: outputKeys.length > 0 && description.data !== undefined,
		},
		// A version with no solve lists none of the outputs Results or Statistics store.
		solved || description.data === undefined
			? undefined
			: {
					names: listedNames,
					identity,
					isResult: (name) => isResultColumn(description.data, name),
				},
	);
	const views = useMemo(() => {
		const source = {
			fields,
			rows: draftRows.map((row) => row.body),
			series,
			outputs: withResults.filter(
				(each) => each.is_output && !isStatisticName(each.name),
			),
			statistics: statisticFields,
			identity,
		};
		return COLUMN_VIEWS.map(
			(each) => [each, viewColumns(each, source)] as const,
		);
	}, [fields, draftRows, series, withResults, statisticFields, identity]);
	const solveFirst = t`Solve the network to see results.`;
	// The framework's measures, and the custom statistics of the rows' own version.
	const statisticsFailed =
		measuresFailed || (statisticSource === undefined && atRows.isError);
	const statisticsKnown =
		measuresKnown && statisticSource !== undefined && !statisticsFailed;
	const savedViews = useTypeViews(framework, type);
	const holdsResults = (columns: ReadonlySet<string>) =>
		description.data !== undefined &&
		[...columns].some((name) => isResultColumn(description.data, name));
	const inIdentity = (name: string) =>
		description.data !== undefined &&
		isIdentity(description.data, identity, listedNames, name);
	const holdsListedInput = (columns: ReadonlySet<string>) =>
		[...columns].some((name) => listedNames.has(name) && !inIdentity(name));
	const knownStatistics = {
		measures:
			measuresKnown && measuresOff === undefined && !measuresFailed
				? new Set(
						statisticFields
							.filter((each) => statisticKind(each.name) === "measure")
							.map((each) => each.name),
					)
				: undefined,
		custom:
			statisticSource === undefined
				? undefined
				: new Set(
						(statisticSource.derived_values ?? []).map((each) =>
							customColumn(each.name),
						),
					),
	};
	// As the built-in Statistics view is, where its own columns are all statistics.
	const statisticsReason = () => {
		if (measuresOff !== undefined) return measuresOff;
		if (!solved) return solveFirst;
		if (statisticsFailed) return t`Couldn't read the statistics.`;
		return statisticsKnown ? undefined : t`Loading…`;
	};
	// What picking each saved view stores: its own columns, without the required fields.
	const savedChoices = new Map<PickedView, ReadonlySet<string>>();
	const saved = savedViews.flatMap(({ name, columns }): OfferedView[] => {
		if (description.data === undefined) return [];
		const view = savedViewId(name);
		const kept = savedColumns(description.data, columns, knownStatistics);
		if (columns.length > 0 && kept.size === 0)
			return [
				{
					view,
					columns: undefined,
					reason: t`This type no longer has any of its columns.`,
				},
			];
		const shows = new Set([...kept, ...pinned]);
		const beyond = [...shows].filter((each) => !inIdentity(each));
		const reason =
			beyond.length > 0 && beyond.every(isStatisticName)
				? statisticsReason()
				: // As a stored choice of results with no input is set aside before a solve.
					!solved && holdsResults(shows) && !holdsListedInput(shows)
					? solveFirst
					: undefined;
		if (reason === undefined) savedChoices.set(view, kept);
		return [
			{ view, columns: reason === undefined ? shows : undefined, reason },
		];
	});
	const builtIn = views.flatMap(([view, columns]): OfferedView[] => {
		const statistics = view === "statistics";
		if (statistics && measuresOff !== undefined)
			return [{ view, columns, reason: measuresOff }];
		if (columns === undefined && (!statistics || statisticsKnown)) return [];
		if ((statistics || view === "results") && !solved)
			return [{ view, columns, reason: solveFirst }];
		if (statistics && statisticsFailed)
			return [{ view, columns, reason: t`Couldn't read the statistics.` }];
		return [
			{
				view,
				columns,
				reason: statistics && !statisticsKnown ? t`Loading…` : undefined,
			},
		];
	});
	const offered = [...builtIn, ...saved];
	const pickable = offered.flatMap(({ view, columns, reason }) =>
		reason === undefined && columns !== undefined
			? [[view, columns] as const]
			: [],
	);
	// A stored statistic is not listed yet, so the choice would read as another view.
	const statisticsPending =
		solved &&
		measuresOff === undefined &&
		!statisticsFailed &&
		!statisticsKnown &&
		[...visible].some(isStatisticName);
	const matchedViews =
		showsGrid && !statisticsPending
			? matchingViews(chosen, visible, listedNames, pickable, [
					"default",
					defaults,
				])
			: undefined;
	// The export writes `name` too, which `fields` never holds.
	const besideCount = (shows: (field: string) => boolean) =>
		Object.entries(globals?.beside ?? {}).reduce(
			(count, [field, columns]) => count + (shows(field) ? columns.length : 0),
			0,
		);
	const countShown = (columns: ReadonlySet<string>) =>
		1 +
		shownFields.filter((each) => columns.has(each.name)).length +
		besideCount(
			(field) =>
				columns.has(field) && shownFields.some((each) => each.name === field),
		);
	const viewEntries = [
		...offered.map(({ view, columns, reason }) =>
			reason === undefined && columns !== undefined
				? { view, count: countShown(columns) }
				: { view, count: undefined, reason },
		),
		{ view: "default" as const, count: countShown(defaults) },
	];
	const pickView = (picked: PickedView) =>
		choose(
			savedChoices.get(picked) ??
				pickable.find(([each]) => each === picked)?.[1],
			true,
		);
	const saveShown = (named: string, replacing?: SavedView) =>
		saveView(
			framework,
			type,
			named,
			// A choice set aside, as Results before a solve, is saved as it will show once
			// listed. A result is listed only on a solved version, a statistic only once
			// the statistics are read, and a port only while a row holds it.
			[
				...(chosen === undefined && storedChoice !== undefined
					? storedChoice
					: visible),
			].filter((each) =>
				listedNames.has(each)
					? true
					: isStatisticName(each)
						? mayOffer(each, knownStatistics)
						: description.data !== undefined &&
							(isResultColumn(description.data, each) ||
								familyMember(description.data, each) !== undefined),
			),
			replacing,
		);
	const networkRef = useMemo(() => ({ project, name }), [project, name]);
	// A chosen statistic counts before it is listed, as only that read lists it.
	const showsStatistic = solved && [...visible].some(isStatisticName);
	const waitingOnNetwork = showsStatistic && statisticSource === undefined;
	// A chosen built-in measure is listed only once the framework's measures are read.
	const waitingOnMeasures =
		showsStatistic &&
		!measuresKnown &&
		[...visible].some((each) => statisticKind(each) === "measure");
	const networkFailure = atRows.error;
	const statistics = useStatisticValues({
		runId: solved ? (statisticSource?.results_run_id ?? undefined) : undefined,
		solved: solved && statisticSource !== undefined,
		sourceErrors: [waitingOnNetwork ? networkFailure : null],
		versionId: current?.version,
		network: networkRef,
		componentType,
		fields: statisticFields,
		measuresKnown,
		probe,
		shown: solved ? visible : NO_COLUMNS,
	});
	const statisticsWait =
		statistics.loading ||
		waitingOnMeasures ||
		(waitingOnNetwork && networkFailure === null);
	// The Global constraints' results sit beside mu, so only an export holding mu waits.
	const allColumnsWait = statisticsWait || globals?.loading === true;
	const shownColumnsWait =
		statisticsWait ||
		(globals?.loading === true &&
			Object.keys(globals.beside).some((field) => visible.has(field)));
	const shownOutputs = useMemo(
		() => withStatistics(outputValues, drafted, statistics.values),
		[outputValues, drafted, statistics.values],
	);
	// A hidden statistic is never read, so it has no column for an export of all of them.
	const columnFields = useMemo(
		() =>
			shownFields.filter(
				(each) => !isStatisticName(each.name) || visible.has(each.name),
			),
		[shownFields, visible],
	);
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
	const seenTarget = useRef<typeof target>(undefined);
	useEffect(() => {
		if (
			target === undefined ||
			targetColumn === undefined ||
			target === seenTarget.current
		)
			return;
		seenTarget.current = target;
		setQuickFilter("");
		if (targetColumn !== "name" && !visible.has(targetColumn))
			reveal(targetColumn);
	}, [target, targetColumn, visible, reveal]);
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
	const focusCell = useMemo(
		() =>
			target === undefined || targetColumn === undefined
				? addedFocus
				: { rowId: target.key, colId: targetColumn },
		[target, targetColumn, addedFocus],
	);
	const seriesLink = useCallback(
		(attribute: string) =>
			seriesPageLink(project, name, version ?? null, type, { attribute }),
		[project, name, version, type],
	);
	const onFocusCellUsed = useCallback(() => {
		if (target === undefined) setAddedFocus(undefined);
		else useSaveVersion.getState().consumeFocus();
	}, [target]);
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
		base,
		current: networkVersion,
		componentType,
		tokens: typeItems === undefined ? undefined : tokens,
		incoming,
		enabled: version === undefined,
		onDeleted: (deleted) => {
			setTicked(NO_TICKS);
			if (focusMovedOn(deleting.opener())) return;
			setHandOff({
				rowIds: deleted
					.filter((key) => key.type === type)
					.map((key) => key.name),
			});
		},
		onConfirmFailed: () => {
			if (!focusMovedOn(deleting.opener())) setHandOff({ rowIds: [] });
		},
	});
	const editing = useTypeEditScope({
		project,
		name,
		version,
		framework,
		type,
		fields: shownFields,
		rows: current,
	});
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
	// Clears what would hide the new row.
	const unhide = () => {
		setQuickFilter("");
		if (only.size > 0)
			void navigate({
				to: ".",
				search: ({ only: _, ...rest }: Record<string, unknown>) => rest,
			});
	};
	// Only the Add menu changes what its main click remembers.
	const addRow = (remember: boolean) => {
		if (editing === undefined) return;
		unhide();
		const base = noun.one;
		const added = editing.addRow(t`New ${base}`);
		if (added === undefined) return;
		if (remember) useAddWay.getState().setWay("row");
		setAddedFocus({ rowId: added, colId: "name" });
	};
	// Undefined while closed. `opened` counts each opening, so one reopened over
	// discarded input starts afresh.
	const [panel, setPanel] = useState<PanelRequest & { opened: number }>();
	const panelHeading = useId();
	const seriesCard = useRef<HTMLElement>(null);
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
						openedRow.id !== undefined &&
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
	const requested = useRef(0);
	const startSeries = (next: PanelRequest, token: number) => {
		// The form the switch replaces is gone at once, whatever follows, so nothing typed
		// into it is lost when a write settles or the request ends early.
		panelUnsaved.current = false;
		setPanel(undefined);
		focusPastPanel();
		const target = next.series;
		const latest =
			target && draftRows.find((each) => tickId(each) === tickId(target.row));
		if (
			target === undefined ||
			latest === undefined ||
			latest.status === "deleted" ||
			current === undefined
		)
			return;
		const reveal = () => {
			if (requested.current === token)
				showPanel({ series: { row: latest, field: target.field } }, false);
		};
		const held = stepsOf(series, target.field.name, latest.key) !== undefined;
		if (held) {
			if (opensSeries(latest, target.field)) reveal();
			return;
		}
		const value = fallbackOf(target.field, latest.body[target.field.name]);
		if (
			editing === undefined ||
			value === undefined ||
			!canStartSeries(target.field, latest) ||
			axis === undefined ||
			axis.length === 0
		)
			return;
		addSeries(
			project,
			name,
			current.version,
			{ type, attribute: target.field.name, component: latest.key },
			axis,
			value,
			(outcome, skipped, reason, lost) => {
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
	const showPanel = (next: PanelRequest | undefined, request = true) => {
		const token = request ? ++requested.current : requested.current;
		if (next?.add) {
			startSeries(next, token);
			return;
		}
		panelUnsaved.current = false;
		if (next === undefined) {
			if (askedToAdd) takeOff(["add"]);
			focusPastPanel();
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
				tickId(next.source.row) === tickId(panel.source.row)));
	const requestPanel = (next: PanelRequest | undefined) => {
		if (samePanel(next)) {
			if (next?.series !== undefined) seriesCard.current?.focus();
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
			columnFields.some((each) => each.name === from.field.name) &&
			grid.current?.isShown((liveSeriesRow ?? from.row).key) === true
		)
			setAddedFocus({
				rowId: (liveSeriesRow ?? from.row).key,
				colId: from.field.name,
			});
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
	const seriesGone =
		seriesField !== undefined &&
		seriesRow !== undefined &&
		current !== undefined &&
		(seriesRemoved(seriesRow, seriesField) ||
			// An input's panel goes with a component the draft deletes.
			(!seriesField.is_output && seriesRow.status === "deleted") ||
			// A row the draft changes has no results of its own, so the grid drops its chip.
			(seriesField.is_output && seriesRow.status !== undefined) ||
			(!settling &&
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
	const panelScope = panel === undefined ? undefined : (editing ?? heldScope);
	if (panelScope !== heldScope) setHeldScope(panelScope);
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
		if (askedToAdd && panel === undefined && version === undefined) {
			openings.current += 1;
			setPanel({ opened: openings.current });
		}
	}
	useEffect(() => {
		if (askedToAdd && version !== undefined) takeOff(["add"]);
	});
	const way = useAddWay((state) => state.way);
	const [importing, setImporting] = useState(false);
	const [dropped, setDropped] = useState<DroppedFiles>();
	const canImport = showsGrid && description.data !== undefined;
	const canDrop = canImport && editing !== undefined;
	const networkFile = useNetworkFileDrop();
	useWindowDropHandler(
		version !== undefined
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
	const addsRows = version === undefined && editing !== undefined;
	const barUp = showsGrid && editing !== undefined && liveTicked.length > 0;
	useEffect(() => {
		if (editing === undefined) grid.current?.cancelEdit();
	}, [editing]);
	const shownRows = view?.count ?? liveRows;
	const narrowed = view?.filtered ?? false;
	const shownColumnCount = countShown(visible);
	const allColumnCount =
		1 +
		columnFields.length +
		besideCount((field) => columnFields.some((each) => each.name === field));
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
			sent: { what: "grid", table: tableOf(componentType) },
		});

	return (
		<div
			ref={fullView}
			{...(full && {
				role: "dialog",
				"data-full-view": "",
				"aria-modal": true,
				"aria-label": t`${label}, full view`,
			})}
			className={cn(
				"flex min-h-0 flex-1 flex-col",
				full && ["fixed inset-0 z-50 bg-background p-3", inPlaceDialogClass],
			)}
		>
			<PopupContainer value={full ? fullView : undefined}>
				<GridBesidePanel
					panelKey={panel?.series === undefined ? "component" : "series"}
					initial={panel?.series === undefined ? 360 : 400}
					grid={
						<TypeCard
							aria-labelledby={title}
							aria-busy={!error && !loaded}
							className={cn(barUp && "pb-20")}
						>
							<TypeCardHeader
								titleId={title}
								project={project}
								name={name}
								version={version}
								type={type}
								declared={typeItems ?? []}
								counts={shownCounts}
								quickFilter={quickFilter}
								onQuickFilterChange={setQuickFilter}
								listCovered={full}
								filterEnd={
									only.size > 0 && (
										<span className="flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-accent ps-3 pe-1 text-sm">
											{t`Only ${onlyCount} ${lower}`}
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
												className="flex size-5 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
											>
												<XIcon className="size-3" />
											</button>
										</span>
									)
								}
							>
								{behind && !error && (
									<span className="text-sm text-muted-foreground">
										{t`Updating…`}
									</span>
								)}
								<ViewPicker
									matched={matchedViews}
									entries={viewEntries}
									saved={description.data === undefined ? NO_VIEWS : savedViews}
									disabled={!showsGrid}
									onPick={pickView}
									onSave={saveShown}
									onRename={(from, to, replacing) =>
										renameView(framework, type, from, to, replacing)
									}
									onDelete={(view) => deleteView(framework, type, view)}
								/>
								<ColumnChooser
									container={full ? fullView : undefined}
									fields={listed}
									visible={visible}
									disabled={!showsGrid}
									onChange={choose}
									onResetWidths={() => grid.current?.resetColumnWidths()}
								/>
								<TooltipButton
									variant="ghost"
									size="icon-sm"
									label={full ? t`Exit full view (Esc)` : t`Full view`}
									aria-label={full ? t`Exit full view` : t`Full view`}
									side="bottom"
									onClick={() => setFull(!full)}
								>
									{full ? <Minimize2Icon /> : <Maximize2Icon />}
								</TooltipButton>
								<span
									aria-hidden
									className="h-5 w-px bg-border @max-sm/toolbar:hidden"
								/>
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
								{version === undefined && (
									<AddMenu
										ref={addTrigger}
										noun={noun}
										disabled={!showsGrid || editing === undefined}
										onRepeat={
											way === "panel"
												? () => requestPanel({})
												: () => addRow(true)
										}
										onAddRow={() => addRow(true)}
										onAddInPanel={() => requestPanel({})}
										onImport={() => {
											setDropped(undefined);
											setImporting(true);
										}}
									/>
								)}
							</TypeCardHeader>
							{(version === undefined || type === GLOBAL_CONSTRAINTS) &&
								loaded && (
									<ResultsBanner
										project={project}
										name={name}
										type={type}
										current={current?.version}
										status={current?.outputs?.status}
									/>
								)}
							{solved && globals?.failure !== undefined && (
								<p
									role="alert"
									className="shrink-0 border-b px-4 py-2 text-sm text-destructive"
								>
									{globals.failure.detail === undefined
										? t`Results could not be read.`
										: t`Results could not be read. ${globals.failure.detail}`}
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
								<ComponentGrid
									ref={grid}
									label={label}
									seriesLink={seriesLink}
									fields={columnFields}
									visible={visible}
									rows={draftRows}
									series={shownSeries}
									draftSeries={draftSeries}
									editing={editing}
									refusals={refusals}
									ticked={ticked}
									onTickedChange={setTicked}
									shownTicked={shownTicked}
									onShownTickedChange={setShownTicked}
									noun={noun}
									onEditRow={openRow("edit")}
									onDuplicateRow={openRow("duplicate")}
									onDeleteRows={deleting.available ? deleting.start : undefined}
									onRestoreRow={deleting.restore}
									deletedReference={deletedReferenceOf}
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
													requestPanel({ series: { row, field }, add: true })
									}
									opensSeries={opensSeries}
									openedSeries={openedSeries}
									focusCell={focusCell}
									onFocusCellUsed={onFocusCellUsed}
									outputs={shownOutputs}
									{...(globals && {
										beside: globals.beside,
										besideFields: globals.besideFields,
										nameNote: globals.nameNote,
									})}
									quickFilter={quickFilter}
									rowFilter={only.size > 0 ? rowFilter : undefined}
									onShownChange={onShownChange}
									noRows={
										addsRows ? undefined : !summary?.description ? null : (
											<p className="mx-auto max-w-110 px-6 py-14 text-center text-muted-foreground">
												{summary.description}
											</p>
										)
									}
									foot={
										addsRows ? (
											<AddRow onAdd={() => addRow(false)} />
										) : undefined
									}
								/>
							)}
							{showsGrid && editing !== undefined && (
								<SelectionBar
									count={liveTicked.length}
									onClear={() => {
										setTicked(NO_TICKS);
										awaited.current.clear();
										grid.current?.focus();
									}}
								>
									<SelectionBarAction
										disabled={onlyTicked === undefined}
										onClick={() => {
											if (onlyTicked !== undefined) openRow("edit")(onlyTicked);
										}}
									>
										<PencilIcon />
										{t`Edit`}
									</SelectionBarAction>
									<SelectionBarAction
										disabled={onlyTicked === undefined}
										onClick={() => {
											if (onlyTicked !== undefined)
												openRow("duplicate")(onlyTicked);
										}}
									>
										<CopyIcon />
										{t`Duplicate`}
									</SelectionBarAction>
									<SelectionBarAction
										disabled={shownColumnsWait}
										onClick={exportTicked}
									>
										<DownloadIcon />
										{t`Export selected`}
									</SelectionBarAction>
									<SelectionBarAction
										variant="destructive"
										disabled={liveTicked.length === 0 || !deleting.available}
										aria-busy={deleting.reading}
										onClick={() => deleting.start(liveTicked)}
									>
										{deleting.reading ? (
											<Loader2Icon className="animate-spin" />
										) : (
											<Trash2Icon />
										)}
										{t`Delete`}
									</SelectionBarAction>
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
										barUp && "pb-20",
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
											panel.series.field.is_output ? outputSeries : savedSeries,
											panel.series.field.name,
											(seriesRow ?? panel.series.row).key,
										)}
										timesteps={
											statisticSource === undefined
												? undefined
												: (statisticSource.timesteps ?? NO_TIMESTEPS)
										}
										axisError={
											statisticSource === undefined && atRows.isError
												? atRows.error
												: undefined
										}
										onAxisRetry={() => void atRows.refetch()}
										landing={landing !== undefined}
										pageError={error ?? undefined}
										onPageRetry={retryRead}
										runId={
											statisticSource !== undefined
												? statisticSource.results_run_id
												: atRows.isError
													? null
													: undefined
										}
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
						(panel !== undefined &&
							panel.series === undefined &&
							panelScope !== undefined &&
							loaded && (
								<Card
									className={cn(
										"max-h-1/2 min-h-0 w-full shrink-0 md:max-h-none",
										barUp && "pb-20",
									)}
								>
									<ComponentPanel
										key={panel.opened}
										mode={
											panel.source === undefined
												? { kind: "add" }
												: panel.source.mode === "edit"
													? { kind: "edit", row: panel.source.row }
													: { kind: "add", source: panel.source.row }
										}
										description={description.data}
										fields={fields}
										series={series}
										shownColumns={visible}
										colours={colours}
										headingId={panelHeading}
										editing={panelScope}
										seriesAxis={axis?.length ? axis : undefined}
										axisReading={
											statisticSource === undefined && !atRows.isError
										}
										axisError={axisError}
										onAxisRetry={() => void atRows.refetch()}
										onOpenSeries={(row, field) =>
											requestPanel({
												series: { row, field },
												back: { mode: "edit", row },
											})
										}
										writable={editing !== undefined}
										noun={noun}
										add={async (bodies, withSeries) => {
											const landed =
												panel.source === undefined
													? useAddWay.getState().begin("panel")
													: undefined;
											const outcome = await panelScope.addComponents(
												bodies,
												withSeries,
											);
											if (outcome === "stored" || outcome === "refused")
												landed?.();
											return outcome;
										}}
										liveRow={(row) =>
											overlayRows(
												readDraft(project, name),
												type,
												componentType,
												items,
											).find((each) => tickId(each) === tickId(row))
										}
										onAdded={(names, mounted) => {
											if (!mounted) return;
											setQuickFilter("");
											// One history step for both, so neither undoes the other.
											if (askedToAdd) takeOff(["add", "only"]);
											else unhide();
											const [first] = names;
											if (first !== undefined)
												setAddedFocus({ rowId: first, colId: "name" });
										}}
										onUnsavedChange={onPanelUnsaved}
										onDone={() => showPanel(undefined)}
										onCancel={() => requestPanel(undefined)}
									/>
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
						if (opener?.isConnected && !(opener as HTMLButtonElement).disabled)
							opener.focus();
						else setHandOff({ rowIds: [] });
						return false;
					}}
				/>
				{canImport && (
					<ImportDialog
						open={importing}
						dropped={dropped}
						onOpenChange={setImporting}
						editing={editing}
						description={description.data}
						rows={draftRows}
						series={series}
						noun={noun}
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
