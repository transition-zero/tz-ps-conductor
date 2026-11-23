import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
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
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { DataGridHandle } from "@/components/data-grid";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { AddMenu } from "@/features/components/add-menu";
import { AddPanel, type AddPanelSource } from "@/features/components/add-panel";
import { ColumnChooser } from "@/features/components/column-chooser";
import { ComponentGrid } from "@/features/components/component-grid";
import { DeleteDialog } from "@/features/components/delete-dialog";
import { ExportMenu } from "@/features/components/export-menu";
import {
	type DroppedFiles,
	ImportDialog,
} from "@/features/components/import-dialog";
import { ResultsBanner } from "@/features/components/results-banner";
import { ResultsSwitch } from "@/features/components/results-switch";
import { TypeList } from "@/features/components/type-list";
import { TypeSwitcher } from "@/features/components/type-switcher";
import { useAddWay } from "@/features/components/use-add-way";
import { useColumnChoice } from "@/features/components/use-column-choice";
import { useDeleteComponents } from "@/features/components/use-delete-components";
import type {
	EditScope,
	WriteUndo,
} from "@/features/components/use-edit-scope";
import { useResultsShown } from "@/features/components/use-results-shown";
import { useStatisticFields } from "@/features/components/use-statistic-fields";
import { useStatisticValues } from "@/features/components/use-statistic-values";
import { useTypeList } from "@/features/components/use-type-list";
import { useWindowFileDrop } from "@/features/components/use-window-file-drop";
import {
	type CellWrite,
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	componentTypeQueryOptions,
	defaultColumns,
	defaultOutputs,
	defaultStatistics,
	deletedReferenceIn,
	gridFields,
	incomingFields,
	inDeclaredOrder,
	isStatisticName,
	type LoadedRenameScope,
	loadRenameScope,
	nextFreeName,
	outputKeysOf,
	outputSeriesOf,
	outputValuesBeside,
	readOnlyNames,
	referenceFields,
	type TypeSeries,
	tickId,
	typedFields,
	withOutputs,
	withStatistics,
} from "@/features/components/utils";
import {
	type Attributes,
	createComponent,
	createComponents,
	currentName,
	type Draft,
	type DraftRow,
	editField,
	editFields,
	findCreate,
	findEntry,
	holdTypedFields,
	holdTypedFieldsOf,
	isHeldAsSaved,
	nameIn,
	overlayRows,
	type RenameScope,
	renameComponent,
	revertField,
	revertFields,
	revertName,
	rowCreate,
	sameValue,
} from "@/features/drafts/draft";
import type { DraftRecord } from "@/features/drafts/record";
import { seriesAt } from "@/features/drafts/series-draft";
import {
	draftKey,
	draftLife,
	draftRevision,
	holdUnload,
	readDraft,
	readDraftRecord,
	subscribeDrafts,
	undoEdit,
	updateDraft,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useDraftUndo, watchStep } from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { type BatchRefusal, sentCell, singular } from "@/features/drafts/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import {
	networkOverviewQueryOptions,
	typeLabel,
	typeNoun,
	typeNounOne,
} from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import {
	CopyIcon,
	DownloadIcon,
	Loader2Icon,
	PanelLeftCloseIcon,
	PanelLeftIcon,
	PlusIcon,
	SearchIcon,
	Trash2Icon,
	XIcon,
} from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

const NO_SERIES: TypeSeries = {};
const NO_ROWS: ComponentBody[] = [];
const NO_REFUSALS: readonly BatchRefusal[] = [];
const NO_TICKS: string[] = [];
const NO_COLUMNS: ReadonlySet<string> = new Set();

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
	if (cells === undefined && values === undefined) return false;
	if (sentCells === undefined && sentValues === undefined) return true;
	return (
		sameValue(cells, sentCells) &&
		(values === sentValues ||
			(values !== undefined &&
				sentValues !== undefined &&
				values.length === sentValues.length &&
				values.every((each, index) => each === sentValues[index])))
	);
}

interface PanelRequest {
	source?: AddPanelSource;
}

export interface ComponentsPageProps {
	project: string;
	name: string;
	version?: string;
	type: string;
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
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const description = useQuery({
		...componentTypeQueryOptions(framework, type),
		enabled: framework !== "",
	});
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
	const summary = types.data?.items.find((each) => each.url_token === type);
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
	const listHidden = useTypeList((state) => state.hidden);
	const toggleList = useTypeList((state) => state.toggleHidden);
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
	const target =
		version === undefined &&
		focus?.project === project &&
		focus.name === name &&
		focus.type === type
			? focus
			: undefined;
	// An earlier version shows what it saved, without the draft.
	const draft = useDraft(project, name, version === undefined);
	const componentType = summary?.component_type ?? "";
	const typeItems = types.data?.items;
	const references = useMemo(
		() =>
			description.data === undefined || typeItems === undefined
				? undefined
				: {
						fields: referenceFields(description.data),
						tokens: new Map(
							typeItems.map((each) => [each.component_type, each.url_token]),
						),
					},
		[description.data, typeItems],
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
	// range. A row a filter hides is loaded. A saved draft's created row comes back keyed
	// by name, so its tick follows from the draft id to that name. The draft can clear
	// before the refetch lands, so the name is held until it appears or the rows refresh.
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
		// The grid drops a tick when its row's id changes, before this runs, so the ticks
		// are read from the last render.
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
				row.id === undefined && row.status !== "created"
					? []
					: [[tickId(row), row.key] as const],
			),
		);
	}, [loadedRows, items]);
	const indexed = current?.held;
	const series =
		indexed !== undefined && Object.hasOwn(indexed, type)
			? (indexed[type] ?? NO_SERIES)
			: NO_SERIES;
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
	const [resultsShown, showResults] = useResultsShown(solved);
	const { fields: statisticFields, measuresKnown } = useStatisticFields(
		framework,
		componentType,
		listedFrom?.derived_values,
		resultsShown,
	);
	const withResults = useMemo(
		() =>
			description.data === undefined
				? []
				: [
						...withOutputs(
							description.data,
							fields,
							outputKeysOf(current?.outputs),
						),
						...statisticFields,
					],
		[description.data, fields, current?.outputs, statisticFields],
	);
	const hasOutputs = withResults.length > fields.length;
	const shownFields = resultsShown ? withResults : fields;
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
	const defaultsFor = useCallback(
		(inputs: ReadonlySet<string>) =>
			description.data === undefined
				? []
				: [
						...defaultOutputs(description.data, withResults, inputs),
						...defaultStatistics(componentType).filter((name) =>
							statisticFields.some((each) => each.name === name),
						),
					],
		[description.data, withResults, componentType, statisticFields],
	);
	const defaults = useMemo(() => {
		const inputs = defaultColumns(fields, bodies, series);
		return new Set([...inputs, ...defaultsFor(inputs)]);
	}, [fields, bodies, series, defaultsFor]);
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
	const [visible, choose, reveal] = useColumnChoice(
		framework,
		type,
		defaults,
		pinned,
		{ names: outputNames, inView: resultsShown, defaultsFor },
	);
	const networkRef = useMemo(() => ({ project, name }), [project, name]);
	const waitingOnNetwork =
		solved &&
		resultsShown &&
		statisticSource === undefined &&
		statisticFields.some((each) => visible.has(each.name));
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
		shown: resultsShown ? visible : NO_COLUMNS,
	});
	const statisticsWait =
		statistics.loading || (waitingOnNetwork && networkFailure === null);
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
	const onFocusCellUsed = useCallback(() => {
		if (target === undefined) setAddedFocus(undefined);
		else useSaveVersion.getState().consumeFocus();
	}, [target]);
	const base = current?.version;
	const referencedBy = description.data?.referenced_by;
	const queryClient = useQueryClient();
	// Whichever answered first is the one read again: rows read after another writer
	// moved the network are newer than it.
	const rowsNewer = behind && rows.dataUpdatedAt > network.dataUpdatedAt;
	useEffect(() => {
		if (!behind) return;
		void queryClient.invalidateQueries({
			queryKey: rowsNewer
				? networkOverviewQueryOptions(project, name).queryKey
				: componentRowsQueryOptions(project, name, type).queryKey,
		});
	}, [behind, rowsNewer, queryClient, project, name, type]);
	// How often this tab has renamed each created row with no id, and to what last, so a
	// second rename begun before the first landed can tell that from another tab taking
	// the create away.
	const createRenames = useRef(
		new Map<string, { count: number; to: string }>(),
	);
	const incoming = useMemo(
		() =>
			typeItems === undefined
				? []
				: incomingFields(
						referencedBy ?? [],
						new Map(
							typeItems.map((each) => [each.component_type, each.url_token]),
						),
					),
		[typeItems, referencedBy],
	);
	const tokens = useMemo(
		() =>
			new Map(
				(typeItems ?? []).map((each) => [each.component_type, each.url_token]),
			),
		[typeItems],
	);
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
			setHandOff({
				rowIds: deleted
					.filter((key) => key.type === type)
					.map((key) => key.name),
			});
		},
		onConfirmFailed: () => setHandOff({ rowIds: [] }),
	});
	// Held here so a rename finds them in the cache and writes at once. An earlier
	// version renames nothing.
	useQueries({
		queries: [...new Set(incoming.map((each) => each.type))].map((holder) => ({
			...componentTypeQueryOptions(framework, holder),
			enabled: framework !== "" && version === undefined,
		})),
	});
	const editing = useMemo((): EditScope | undefined => {
		if (version !== undefined || base === undefined) return undefined;
		// The rows are those of a version the network has moved past, such as one a save
		// just wrote, until they are read again.
		if (networkVersion !== undefined && networkVersion !== base)
			return undefined;
		const clear = (row: DraftRow, field: string) =>
			useSaveVersion
				.getState()
				.clearRefusal(draftKey(project, name), type, row.key, field);
		// Resolves once the edit is stored or taken out of the log. A refused write keeps
		// it there for the next write, which replays it, and calls `refused`.
		const write = (
			change: Parameters<typeof updateDraft>[3],
			refused?: () => void,
		) =>
			new Promise<WriteOutcome>((settled) => {
				useDraftUndo.getState().undoable(project, name, () =>
					updateDraft(project, name, base, change, (outcome) => {
						if (outcome === "refused") refused?.();
						else settled(outcome);
					}),
				);
			});
		// As `write`, but settles a refused write too, for a caller that must answer.
		const settledWrite = (
			change: Parameters<typeof updateDraft>[3],
			refused?: () => void,
		) =>
			new Promise<WriteOutcome>((done) => {
				void write(change, () => {
					refused?.();
					done("refused");
				}).then((outcome) => done(outcome as WriteOutcome));
			});
		const typed =
			description.data === undefined ? [] : typedFields(description.data, type);
		const holding = (record: Draft, next: Draft, row: DraftRow) => {
			const held = holdTypedFields(
				next,
				record,
				{ type, name: row.key },
				row.saved,
				typed,
				tokens,
			);
			return sameValue(held, record) ? record : held;
		};
		// An entry for a component the version shown lacks, as a stale draft holds, keeps
		// its name too.
		const taken = (draft: Draft | undefined, key: string) =>
			new Set([
				...overlayRows(draft, type, componentType, items)
					.filter((each) => each.key !== key)
					.flatMap((each) => [each.body.name, each.saved?.name ?? each.key]),
				...(draft?.entries ?? [])
					.filter((each) => each.type === type && each.name !== key)
					.flatMap((each) => [each.name, currentName(each)]),
			]);
		// A rename and a name's Revert may wait on a read, and apply only to the draft
		// they began on, in this tab or a replay of another tab's, while the row keeps the
		// name it showed.
		// `to` is the name the row ends with; a draft that already holds it needs nothing.
		const renaming = (
			row: DraftRow,
			to: string,
			failed: string,
			change: (
				current: Draft,
				scope: RenameScope,
				refuse: (title: string, description?: string) => Draft,
			) => Draft,
			// Answers a refused write at once rather than waiting for its replay, which
			// would read the referrers again if they moved meanwhile.
			answerRefused = false,
			// What still applies once the component already holds `to`, as when another
			// rename of it landed first.
			renamedAlready: (current: Draft) => Draft = (current) => current,
		) => {
			const key = { type, name: row.key };
			const shown = row.body.name;
			const startBase = readDraftRecord(project, name)?.baseVersion ?? base;
			const life = draftLife(project, name);
			// Another tab can rename the create away and give its name to another, which
			// only the id tells apart; a create `frontend/` wrote has none.
			const createId = row.status === "created" ? row.id : undefined;
			const renamedBefore = createRenames.current.get(row.key)?.count ?? 0;
			// Leaving asks while a read or write is under way, but not once a write is
			// refused; the store's warning says the rest.
			let release = () => {};
			const hold = () => {
				release();
				void holdUnload(
					new Promise<void>((resolve) => {
						release = resolve;
					}),
				);
			};
			const attempt = async (
				retried: boolean,
			): Promise<"applied" | "told" | "dropped"> => {
				let loaded: LoadedRenameScope;
				try {
					loaded = await loadRenameScope(
						queryClient,
						{ project, name, framework },
						componentType,
						incoming,
						readDraft(project, name),
						key,
					);
				} catch {
					toast.add({
						title: failed,
						description: t`The components that name it could not be read.`,
						type: "error",
					});
					return "told";
				}
				// The edit can run more than once; the last run is the one stored.
				let refusal: { title: string; description?: string } | undefined;
				let stale = false;
				const outcome = await (answerRefused ? settledWrite : write)(
					(current, currentLife) => {
						refusal = undefined;
						stale = false;
						const refuse = (title: string, description?: string) => {
							refusal = { title, description };
							return current;
						};
						if (life !== undefined && currentLife !== life)
							return refuse(
								failed,
								t`The draft was discarded or replaced while the components that name it were read.`,
							);
						const created =
							row.status === "created"
								? findCreate(current, key, createId)
								: undefined;
						const ours = createRenames.current.get(row.key);
						if (row.status === "created" && created === undefined)
							return createId !== undefined ||
								(ours?.count ?? 0) === renamedBefore ||
								(ours?.to === to &&
									findCreate(current, { type, name: to }, undefined) !==
										undefined)
								? current
								: refuse(
										failed,
										t`It was renamed again while the components that name it were read.`,
									);
						if (current.baseVersion !== startBase)
							return refuse(
								failed,
								t`The draft moved to another version while the components that name it were read.`,
							);
						const now = created?.name ?? nameIn(current, key);
						if (now === to) return renamedAlready(current);
						if (now !== shown)
							return refuse(
								failed,
								t`It was renamed again while the components that name it were read.`,
							);
						if (!loaded.covers(current, key)) {
							if (retried)
								return refuse(
									failed,
									t`The draft kept changing while the components that name it were read.`,
								);
							stale = true;
							return current;
						}
						const changed = change(current, loaded.scope, refuse);
						const next =
							changed === current || refusal !== undefined
								? changed
								: holding(current, changed, row);
						if (row.status === "created" && next !== current)
							createRenames.current.set(row.key, {
								count: renamedBefore + 1,
								to,
							});
						return next;
					},
					() => release(),
				);
				// "changed" is an Undo taking the rename out of the log, which a retry would
				// put back.
				if (stale && outcome === "stored") {
					hold();
					return attempt(true);
				}
				if (refusal !== undefined) {
					toast.add({ ...refusal, type: "error" });
					return "told";
				}
				if (outcome === "stored") clear(row, "name");
				return outcome === "changed" ? "dropped" : "applied";
			};
			hold();
			return attempt(false).finally(() => release());
		};
		// Every write, then every create, as one draft change.
		const writeCells = (
			writes: readonly CellWrite[],
			creates: readonly (Attributes & { name: string })[],
		) => {
			useSaveVersion.getState().clearRefusals(
				draftKey(project, name),
				type,
				writes.map(({ row, field }) => ({ name: row.key, field })),
			);
			let edit: number | undefined;
			const step = useDraftUndo.getState().undoable(project, name, () => {
				edit = updateDraft(project, name, base, (record) => {
					const kept = writes.filter(
						({ row }) =>
							row.status !== "created" ||
							rowCreate(record, type, row) !== undefined,
					);
					const edited =
						kept.length === 0
							? record
							: holdTypedFieldsOf(
									editFields(
										record,
										type,
										kept.map(({ row, field, value }) => ({
											name: row.key,
											field,
											value,
											saved: row.saved,
										})),
									),
									record,
									type,
									[
										...new Map(kept.map(({ row }) => [row.key, row])).values(),
									].map((row) => ({ name: row.key, saved: row.saved })),
									typed,
									tokens,
								);
					const next = createComponents(edited, type, creates);
					return sameValue(next, record) ? record : next;
				});
				return edit;
			});
			return { step, edit };
		};
		const stepUndo = (step: number | undefined): WriteUndo | undefined =>
			step === undefined
				? undefined
				: {
						undo: () => useDraftUndo.getState().undoStep(project, name, step),
						onStale: (listener) => watchStep(project, name, step, listener),
					};
		return {
			key: JSON.stringify([project, name, type, base]),
			project,
			name,
			framework,
			type,
			tokens,
			fields: shownFields,
			// Checked against the draft the change applies to, which the store can replay it
			// over: a row the draft added takes no edit once another tab drops the create.
			edit: (row, field, value) =>
				write((record) => {
					const key = { type, name: row.key };
					if (
						row.status === "created" &&
						rowCreate(record, type, row) === undefined
					) {
						return record;
					}
					return holding(
						record,
						editField(record, key, field, value, row.saved),
						row,
					);
				}).then((outcome) => {
					if (outcome === "stored") clear(row, field);
					return outcome;
				}),
			revert: (row, field) => {
				const key = { type, name: row.key };
				if (field !== "name") {
					void write((record) =>
						holding(record, revertField(record, key, field), row),
					).then((outcome) => {
						if (outcome === "stored") clear(row, field);
					});
					return;
				}
				if (typeItems === undefined) return;
				const component = row.body.name;
				void renaming(
					row,
					row.key,
					t`Couldn't put back the name of ${component}.`,
					(current, scope) => revertName(current, key, scope),
				);
			},
			revertCells: (cells) => {
				const reverts = cells.map(({ row, field }) => ({
					name: row.key,
					field,
				}));
				useSaveVersion
					.getState()
					.clearRefusals(draftKey(project, name), type, reverts);
				const rows = new Map(cells.map(({ row }) => [row.key, row]));
				write((current) => {
					const held = holdTypedFieldsOf(
						revertFields(current, type, reverts),
						current,
						type,
						[...rows.values()].map((row) => ({
							name: row.key,
							saved: row.saved,
						})),
						typed,
						tokens,
					);
					return sameValue(held, current) ? current : held;
				});
			},
			editCells: (writes) => stepUndo(writeCells(writes, []).step),
			importRows: (writes, creates) => {
				const before = readDraftRecord(project, name);
				const { step, edit } = writeCells(writes, creates);
				if (step !== undefined) return stepUndo(step);
				const after = readDraftRecord(project, name);
				if (after !== undefined || before === undefined) return undefined;
				// The shared history keeps nothing once the draft is empty, so the import
				// takes itself back while nothing else has written.
				const revision = draftRevision(project, name);
				return {
					undo: () => {
						if (draftRevision(project, name) === revision)
							undoEdit(project, name, edit, before);
					},
					onStale: (listener) => {
						const stop = subscribeDrafts(() => {
							if (draftRevision(project, name) === revision) return;
							stop();
							listener();
						});
						return stop;
					},
				};
			},
			...(typeItems !== undefined && {
				rename: (row: DraftRow, to: string) => {
					const from = row.body.name;
					void renaming(
						row,
						to,
						t`Couldn't rename ${from}.`,
						(current, scope, refuse) =>
							taken(current, row.key).has(to)
								? refuse(
										t`${to} is already in use, so the rename of ${from} was not kept.`,
									)
								: renameComponent(
										current,
										{ type, name: row.key },
										to,
										row.saved,
										scope,
									),
					);
				},
			}),
			revertible: (row, field) =>
				!row.followed?.includes(field) &&
				!isHeldAsSaved(
					readDraft(project, name),
					{ type, name: row.key },
					field,
					typed,
				),
			namesInUse: (key) => taken(readDraft(project, name), key),
			// The store applies an edit to the draft it shows before writing it, so the
			// name is known, and the row drawn, at once.
			addRow: (base) => {
				let added: string | undefined;
				void write((record) => {
					const name = nextFreeName(base, taken(record, ""));
					const next = createComponent(record, type, { name });
					added = next === record ? undefined : name;
					return next;
				});
				return added;
			},
			addComponents: (bodies) =>
				settledWrite((record) =>
					bodies.reduce(
						(draft, body) => createComponent(draft, type, body),
						record,
					),
				),
			applyEdit: async (row, writes, to) => {
				const fields = (draft: Draft, key: string) =>
					editFields(
						draft,
						type,
						writes.map(({ field, value }) => ({
							name: key,
							field,
							value,
							saved: row.saved,
						})),
					);
				useSaveVersion.getState().clearRefusals(
					draftKey(project, name),
					type,
					[
						...writes.map(({ field }) => field),
						...(to === undefined ? [] : ["name"]),
					].map((field) => ({ name: row.key, field })),
				);
				// A rename the grid already made leaves only the fields to write.
				if (to === undefined || to === row.body.name) {
					const outcome = await settledWrite((record) =>
						row.status === "created" &&
						rowCreate(record, type, row) === undefined
							? record
							: holding(record, fields(record, row.key), row),
					);
					return outcome === "changed" ? "dropped" : "applied";
				}
				const from = row.body.name;
				return renaming(
					row,
					to,
					t`Couldn't rename ${from}.`,
					(current, scope, refuse) => {
						if (taken(current, row.key).has(to))
							return refuse(
								t`${to} is already in use, so the rename of ${from} was not kept.`,
							);
						const renamed = renameComponent(
							current,
							{ type, name: row.key },
							to,
							row.saved,
							scope,
						);
						return fields(renamed, row.status === "created" ? to : row.key);
					},
					true,
					(current) =>
						holding(
							current,
							fields(current, row.status === "created" ? to : row.key),
							row,
						),
				);
			},
			retry: () => void write((record) => record),
		};
	}, [
		version,
		base,
		networkVersion,
		project,
		name,
		framework,
		typeItems,
		tokens,
		incoming,
		description.data,
		shownFields,
		type,
		componentType,
		items,
		queryClient,
		t,
	]);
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
	const addRow = () => {
		if (editing === undefined) return;
		unhide();
		const base = noun.one;
		const added = editing.addRow(t`New ${base}`);
		if (added === undefined) return;
		useAddWay.getState().setWay("row");
		setAddedFocus({ rowId: added, colId: "name" });
	};
	// Undefined while closed. `opened` counts each opening, so one reopened over
	// discarded input starts afresh.
	const [panel, setPanel] = useState<{
		source?: AddPanelSource;
		opened: number;
	}>();
	const openings = useRef(0);
	const addTrigger = useRef<HTMLButtonElement>(null);
	const panelUnsaved = useRef(false);
	const onPanelUnsaved = useCallback((unsaved: boolean) => {
		panelUnsaved.current = unsaved;
	}, []);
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
	const showPanel = (next: PanelRequest | undefined) => {
		panelUnsaved.current = false;
		if (next === undefined) {
			if (askedToAdd) takeOff(["add"]);
			// An empty grid has no cell to take focus.
			if (shownRows === 0) addTrigger.current?.focus();
			else grid.current?.focus();
			setPanel(undefined);
			return;
		}
		openings.current += 1;
		setPanel({ ...next, opened: openings.current });
	};
	const samePanel = (next: PanelRequest | undefined) =>
		next !== undefined &&
		panel !== undefined &&
		next.source?.mode === panel.source?.mode &&
		(next.source === undefined ||
			(panel.source !== undefined &&
				tickId(next.source.row) === tickId(panel.source.row)));
	const requestPanel = (next: PanelRequest | undefined) => {
		if (samePanel(next)) return;
		if (panel !== undefined && panelUnsaved.current) setAsking({ next });
		else showPanel(next);
	};
	// The open panel's last scope, kept while a refresh takes `editing` away, so the
	// panel stays mounted and keeps its input.
	const [heldScope, setHeldScope] = useState<EditScope>();
	const panelScope = panel === undefined ? undefined : (editing ?? heldScope);
	if (panelScope !== heldScope) setHeldScope(panelScope);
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
	const canImport =
		showsGrid &&
		editing !== undefined &&
		description.data !== undefined &&
		base !== undefined;
	useWindowFileDrop((files) => {
		if (version !== undefined) return;
		if (!canImport) {
			if (error) return;
			toast.add({
				title: t`Wait for the table to load, then drop the file again.`,
				type: "warning",
			});
			return;
		}
		const [file] = files;
		if (
			files.length === 1 &&
			file !== undefined &&
			!file.name.toLowerCase().endsWith(".csv")
		) {
			const refused = file.name;
			toast.add({
				title: t`Couldn't import ${refused}.`,
				description: t`It isn't a .csv file.`,
				type: "error",
			});
			return;
		}
		setDropped({ files });
		setImporting(true);
	});
	const openRow = (mode: AddPanelSource["mode"]) => (row: DraftRow) =>
		requestPanel({ source: { mode, row } });
	const duplicating = liveTicked.length === 1 ? liveTicked[0] : undefined;
	const barUp = showsGrid && editing !== undefined && liveTicked.length > 0;
	useEffect(() => {
		if (editing === undefined) grid.current?.cancelEdit();
	}, [editing]);
	const shownRows = view?.count ?? liveRows;
	const narrowed = view?.filtered ?? false;
	// The export writes `name` too, which `fields` never holds.
	const shownColumnCount =
		1 + shownFields.filter((each) => visible.has(each.name)).length;
	const allColumnCount = 1 + columnFields.length;
	const onlyCount = i18n.number(only.size);
	const exportCsv = (allColumns: boolean) => {
		if (grid.current === null) return;
		grid.current.exportCsv({
			fileName: narrowed ? `${type}-filtered` : type,
			allColumns,
		});
		const of = i18n.number(liveRows);
		const count = i18n.number(shownRows);
		toast.add({
			title: plural(shownRows, {
				one: "Exported # row as CSV",
				other: "Exported # rows as CSV",
			}),
			description: narrowed
				? t`Filtered view: ${count} of ${of} ${lower}`
				: undefined,
			type: "success",
		});
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
			<Card
				aria-labelledby={title}
				aria-busy={!error && !loaded}
				className={cn("min-h-0 min-w-0 flex-1", barUp && "pb-20")}
			>
				<div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
						<div className="flex items-center gap-3 self-stretch">
							<Button
								variant="ghost"
								size="icon"
								aria-label={
									listHidden ? t`Show components list` : t`Hide components list`
								}
								title={
									listHidden ? t`Show components list` : t`Hide components list`
								}
								onClick={toggleList}
								className="text-muted-foreground"
							>
								{listHidden ? <PanelLeftIcon /> : <PanelLeftCloseIcon />}
							</Button>
							<span
								aria-hidden
								className="mx-0.5 w-px self-stretch bg-border"
							/>
						</div>
						<h1 id={title} className="flex min-w-0 items-center">
							<TypeSwitcher
								project={project}
								name={name}
								version={version ?? null}
								type={type}
								declared={types.data?.items ?? []}
								counts={shownCounts}
							/>
						</h1>
						<InputGroup
							variant="filled"
							className="h-8 w-55 min-w-40 shrink rounded-md"
						>
							<InputGroupAddon className="ps-3 text-foreground-secondary">
								<SearchIcon />
							</InputGroupAddon>
							<InputGroupInput
								type="search"
								value={quickFilter}
								onChange={(event) => setQuickFilter(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Escape") setQuickFilter("");
								}}
								placeholder={t`Filter rows`}
								aria-label={t`Filter rows`}
							/>
						</InputGroup>
						{only.size > 0 && (
							<span className="flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-accent ps-3 pe-1 text-sm">
								{t`Only ${onlyCount} ${lower}`}
								<button
									type="button"
									aria-label={t`Show every row`}
									onClick={() =>
										void navigate({
											to: ".",
											search: ({ only: _, ...rest }: Record<string, unknown>) =>
												rest,
										})
									}
									className="flex size-5 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
								>
									<XIcon className="size-3" />
								</button>
							</span>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-3">
						{behind && !error && (
							<span className="text-sm text-muted-foreground">
								{t`Updating…`}
							</span>
						)}
						{hasOutputs && (
							<ResultsSwitch
								shown={resultsShown}
								disabled={!loaded}
								onChange={showResults}
							/>
						)}
						<ColumnChooser
							fields={listed}
							visible={visible}
							disabled={!showsGrid}
							onChange={choose}
							onResetWidths={() => grid.current?.resetColumnWidths()}
						/>
						<span aria-hidden className="h-5 w-px bg-border" />
						<ExportMenu
							shown={shownRows}
							total={liveRows}
							filtered={narrowed}
							shownColumns={shownColumnCount}
							allColumns={allColumnCount}
							disabled={!showsGrid || statisticsWait}
							onExport={exportCsv}
						/>
						{version === undefined && (
							<AddMenu
								ref={addTrigger}
								noun={noun}
								disabled={!showsGrid || editing === undefined}
								onRepeat={way === "panel" ? () => requestPanel({}) : addRow}
								onAddRow={addRow}
								onAddInPanel={() => requestPanel({})}
								onImport={() => {
									setDropped(undefined);
									setImporting(true);
								}}
							/>
						)}
					</div>
				</div>
				{version === undefined && loaded && hasOutputs && (
					<ResultsBanner
						project={project}
						name={name}
						type={type}
						current={current?.version}
						status={current?.outputs?.status}
					/>
				)}
				{error ? (
					<ReadFailed
						title={t`${label} could not be read`}
						error={error}
						onRetry={() => {
							if (network.isError) void network.refetch();
							// The series' version may have gone, and the rows read the current one.
							if (rows.isError || networkStuck || seriesIndex.isError) {
								void rows.refetch();
							}
							if (description.isError) void description.refetch();
							if (seriesIndex.isError) void seriesIndex.refetch();
						}}
						className="items-center p-10 text-center"
					/>
				) : !loaded ? (
					<SkeletonRows />
				) : (
					<ComponentGrid
						ref={grid}
						label={label}
						fields={columnFields}
						visible={visible}
						rows={draftRows}
						series={shownSeries}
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
						focusCell={focusCell}
						onFocusCellUsed={onFocusCellUsed}
						outputs={shownOutputs}
						quickFilter={quickFilter}
						rowFilter={only.size > 0 ? rowFilter : undefined}
						onShownChange={onShownChange}
						noRows={
							<div className="mx-auto max-w-110 px-6 py-14 text-center">
								<p className="font-medium text-foreground">
									{t`No ${lower} in this network`}
								</p>
								{summary?.description && (
									<p className="mt-1.5 text-muted-foreground">
										{summary.description}
									</p>
								)}
								{editing !== undefined && (
									<Button
										variant="ghost"
										size="sm"
										onClick={addRow}
										// The grid's no-rows overlay covers its header rows too and takes no
										// pointer events; 19 clears the band and the column headers.
										style={{ pointerEvents: "auto" }}
										className="absolute start-2 top-19 text-foreground-secondary"
									>
										<PlusIcon />
										{t`Add a row`}
									</Button>
								)}
							</div>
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
							disabled={duplicating === undefined}
							onClick={() => {
								if (duplicating !== undefined)
									openRow("duplicate")(duplicating);
							}}
						>
							<CopyIcon />
							{t`Duplicate`}
						</SelectionBarAction>
						<SelectionBarAction
							disabled={statisticsWait}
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
			</Card>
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
					version={base}
					description={description.data}
					rows={draftRows}
					series={series}
					noun={noun}
				/>
			)}
			{panel !== undefined && panelScope !== undefined && showsGrid && (
				<AddPanel
					key={panel.opened}
					editing={panelScope}
					writable={editing !== undefined}
					componentType={componentType}
					noun={noun}
					fields={fields}
					shownColumns={visible}
					series={series}
					source={panel.source}
					liveRow={(row) =>
						overlayRows(
							readDraft(project, name),
							type,
							componentType,
							items,
						).find((each) => tickId(each) === tickId(row))
					}
					reserved={barUp}
					onAdded={(names, mounted) => {
						if (panel.source === undefined)
							useAddWay.getState().setWay("panel");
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
			)}
			<Dialog
				open={asking !== undefined || blocker.status === "blocked"}
				onOpenChange={(open) => {
					if (open) return;
					setAsking(undefined);
					blocker.reset?.();
				}}
			>
				<DialogContent showCloseButton={false} className="sm:max-w-100">
					<DialogHeader>
						<DialogTitle>{t`Discard your input?`}</DialogTitle>
					</DialogHeader>
					<DialogFooter>
						<Button
							variant="outline"
							onClick={() => {
								setAsking(undefined);
								blocker.reset?.();
							}}
						>
							{t`Keep editing`}
						</Button>
						<Button
							variant="destructive"
							onClick={() => {
								if (blocker.status === "blocked") {
									panelUnsaved.current = false;
									blocker.proceed();
								} else if (asking !== undefined) showPanel(asking.next);
								setAsking(undefined);
							}}
						>
							{t`Discard`}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"];
const SKELETON_COLUMNS = ["a", "b", "c", "d", "e"];

function SkeletonRows() {
	return (
		<div className="flex flex-col">
			{SKELETON_ROWS.map((row) => (
				<div key={row} className="flex h-9 items-center gap-6 border-b px-4">
					{SKELETON_COLUMNS.map((column) => (
						<Skeleton key={column} className="h-3 flex-1 bg-foreground/8" />
					))}
				</div>
			))}
		</div>
	);
}
