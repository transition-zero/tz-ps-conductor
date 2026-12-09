import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type CSSProperties,
	useCallback,
	useEffect,
	useInsertionEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type ChartStore,
	ChartStoreContext,
	ChartTimeWindow,
	type ChartWindow,
	createChartStore,
} from "@/components/chart";
import type { CellRange, DataGridHandle } from "@/components/data-grid";
import { SetCellsDialog } from "@/components/set-cells-dialog";
import { useTypeReferences } from "@/features/components/use-type-references";
import {
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	componentTypeQueryOptions,
	outputSeriesOf,
	referenceFields,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import {
	type DraftRow,
	overlayRows,
	withoutShadowed,
} from "@/features/drafts/draft";
import type { DraftRecord } from "@/features/drafts/record";
import { seriesPart } from "@/features/drafts/record";
import {
	axisCompatible,
	axisFingerprint,
	changedSeries,
	editedSeries,
	extendedFloat,
	fallbackOf,
	type SeriesDraft,
	seriesAt,
} from "@/features/drafts/series-draft";
import { createIdOf } from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import {
	labelInstant,
	timestepLabel,
} from "@/features/networks/time-axis/timesteps";
import { useNetworkFileDrop } from "@/features/networks/use-network-file-drop";
import {
	networkOverviewQueryOptions,
	typeLabel,
	typeNoun,
} from "@/features/networks/utils";
import { shortId } from "@/features/runs/utils";
import { cellRefusal } from "@/features/series/cell-edits";
import { readAxis } from "@/features/series/fit";
import { ImportSheetDialog } from "@/features/series/import-sheet-dialog";
import { isOneColumn, pastedFile } from "@/features/series/pasted-file";
import {
	SeriesChart,
	type SeriesChartSeries,
} from "@/features/series/series-chart";
import { SeriesPageDownload } from "@/features/series/series-page-download";
import { SeriesPageFilters } from "@/features/series/series-page-filters";
import { SeriesPageLoad } from "@/features/series/series-page-load";
import {
	type SeriesPageColumn,
	SeriesPageValues,
	type ShownPage,
} from "@/features/series/series-page-values";
import { SeriesPanelFailed } from "@/features/series/series-panel";
import { seriesSetQueryOptions } from "@/features/series/series-read";
import {
	defaultAttribute,
	dropEmpty,
	filterFields,
	heldBy,
	heldWithDraft,
	isOutputSeries,
	matchRows,
	pageOf,
	type SeriesSetSearch,
	type SetPage,
	seriesField,
	takesSeries,
} from "@/features/series/series-set";
import { usePastedText } from "@/features/series/use-pasted-text";
import { useShownSeriesPage } from "@/features/series/use-shown-series-page";
import { seriesColours } from "@/features/series/utils";
import { componentTypeLink, tabLinks } from "@/features/shell/tab-links";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import {
	WindowDropKind,
	WindowDropLine,
	WindowDropTitle,
} from "@/features/shell/window-drop";
import { own } from "@/lib/own";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { ChevronLeft, ChevronRight, Upload } from "@/ui/icons";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

export interface SeriesPageProps {
	project: string;
	name: string;
	// Set on an earlier version, which edits nothing.
	version?: string;
	type: string;
	search: SeriesSetSearch;
	// Applied to the latest search, so two changes in one render both land.
	onSearch: (
		update: (search: SeriesSetSearch) => SeriesSetSearch,
		replace?: boolean,
	) => void;
}

// The grid sits beside the chart while it is narrow enough: one component on board One,
// four on board Output; eight stack under the chart on board Page.
const BESIDE = 4;
const STACKED_HEIGHT = 280;
const BESIDE_HEIGHT = 540;
const NO_SERIES: TypeSeries = {};
const NO_LABELS: readonly string[] = [];
// The app's form of a timestep, which `timestepLabel` writes, whole.
const APP_LABEL = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

const asNumber = (value: ExtendedFloat | undefined) =>
	value === undefined ? Number.NaN : Number(value);

/** Every series of one attribute across a type, 8 components a page. */
export function SeriesPage({
	project,
	name,
	version,
	type,
	search,
	onSearch,
}: SeriesPageProps) {
	const { t, i18n } = useLingui();
	useShownSeriesPage();
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const framework = network.data?.framework ?? "";
	const description = useQuery({
		...componentTypeQueryOptions(framework, type),
		enabled: framework !== "",
	});
	const { typeItems, tokens } = useTypeReferences(framework, type);
	// As the Components grid has them, so a reference follows the draft's renames.
	const references = useMemo(
		() =>
			description.data === undefined || typeItems === undefined
				? undefined
				: { fields: referenceFields(description.data), tokens },
		[description.data, typeItems, tokens],
	);
	const rows = useQuery(
		componentRowsQueryOptions(project, name, type, version),
	);
	const index = useQuery({
		...componentSeriesQueryOptions(project, name, rows.data?.version_id ?? ""),
		enabled: rows.data !== undefined,
	});
	const earlier = version !== undefined;
	// The network read at the rows' version, so the axis and the solve are theirs.
	const atRows = useQuery({
		...networkOverviewQueryOptions(
			project,
			name,
			earlier ? version : rows.data?.version_id,
		),
		enabled: rows.data !== undefined,
	});
	const record = useDraftRecord(project, name, !earlier);
	const draft = useDraft(project, name, !earlier);
	const componentType = description.data?.component_type ?? "";
	const timesteps = atRows.data?.timesteps ?? NO_LABELS;
	const rowsVersion = rows.data?.version_id;
	// A draft's edits are by position, so they hold only on the axis they were made on.
	const part = useMemo(() => {
		const held = seriesPart(record);
		// As the panel: a draft on another version takes no write here, so it shows none.
		return held !== undefined &&
			held.baseVersion === rowsVersion &&
			(held.baseAxis === undefined ||
				axisCompatible(held.baseAxis, axisFingerprint(timesteps)))
			? held
			: undefined;
	}, [record, rowsVersion, timesteps]);
	const savedSeries =
		index.data !== undefined && Object.hasOwn(index.data.series, type)
			? (index.data.series[type] ?? NO_SERIES)
			: NO_SERIES;
	// The components the draft leaves; one it deletes holds no series.
	const left = useMemo(
		() =>
			new Set(
				overlayRows(draft, type, componentType, rows.data?.items ?? [])
					.filter((row) => row.status !== "deleted")
					.map((row) => row.key),
			),
		[draft, type, componentType, rows.data],
	);
	const inputSeries = useMemo(
		() =>
			heldBy(heldWithDraft(savedSeries, part, type, timesteps.length), left),
		[savedSeries, part, type, timesteps.length, left],
	);
	const solved = rows.data?.outputs?.status === "succeeded";
	const outputSeries = useMemo(
		() => (solved ? outputSeriesOf(rows.data?.outputs) : NO_SERIES),
		[solved, rows.data?.outputs],
	);
	// Each input that takes a series, with a port-family member the index or the draft
	// holds; each output the solve holds, a member among them.
	const { inputs, outputs } = useMemo(() => {
		const fields = description.data?.fields ?? [];
		const named = (
			names: readonly string[],
			keep: (field: FieldDescription) => boolean,
			declared: FieldDescription[],
		) => {
			const listed = [...declared];
			for (const name of names) {
				if (listed.some((each) => each.name === name)) continue;
				const member = description.data && seriesField(description.data, name);
				if (member && keep(member)) listed.push(member);
			}
			return listed;
		};
		return {
			inputs: named(
				Object.keys(inputSeries),
				takesSeries,
				fields.filter(takesSeries),
			),
			outputs: named(
				Object.keys(outputSeries),
				isOutputSeries,
				fields.filter(
					(each) =>
						isOutputSeries(each) && Object.hasOwn(outputSeries, each.name),
				),
			),
		};
	}, [description.data, inputSeries, outputSeries]);
	const asked =
		description.data === undefined
			? undefined
			: seriesField(description.data, search.attribute);
	// An output the solve no longer holds, after a save or another solve, falls back to
	// the default.
	const kept =
		asked !== undefined &&
		(!asked.is_output ||
			rows.data === undefined ||
			Object.hasOwn(outputSeries, asked.name))
			? asked
			: undefined;
	// Once the rows' read confirms it, the URL lets go of an output the solve no longer
	// holds, so a reload or another filter does not ask for it.
	const vanished =
		asked?.is_output === true &&
		rows.isSuccess &&
		!rows.isFetching &&
		!Object.hasOwn(outputSeries, asked.name);
	const forget = useRef(onSearch);
	forget.current = onSearch;
	useEffect(() => {
		if (!vanished) return;
		forget.current(
			({ attribute: _attribute, page: _page, ...rest }) => dropEmpty(rest),
			true,
		);
	}, [vanished]);
	const defaultName = defaultAttribute(inputs, (each) =>
		Object.hasOwn(inputSeries, each),
	);
	const field =
		kept ?? inputs.find((each) => each.name === defaultName) ?? outputs[0];
	const pickable =
		field !== undefined &&
		takesSeries(field) &&
		!inputs.some((each) => each.name === field.name)
			? [...inputs, field]
			: inputs;
	const attribute = field?.name;
	const output = field?.is_output === true;
	// The rows are of a version the network has moved past, such as one a save just
	// wrote: an edit there would start a draft on the version saved over.
	const behind =
		!earlier &&
		network.data !== undefined &&
		rows.data !== undefined &&
		rows.data.version_id !== network.data.version_id;
	const readOnly = earlier || output || behind;
	const access = useDraftAccess();
	const reads = access === "reader";
	const locked = readOnly || reads;
	// An insertion effect, as it runs before any child's effects: a change of version can
	// take the grid away, and its open editor commits as it unmounts.
	const shownAxis = useMemo(() => axisFingerprint(timesteps), [timesteps]);
	const shown = useRef<ShownPage>({
		version: rows.data?.version_id,
		axis: shownAxis,
		editable: !locked,
	});
	useInsertionEffect(() => {
		shown.current = {
			version: rows.data?.version_id,
			axis: shownAxis,
			editable: !locked,
		};
	});
	// Each time the tab becomes a reader, so a file read begun before it opens nothing
	// once the tab writes again.
	const demotions = useRef(0);
	useInsertionEffect(() => {
		if (reads) demotions.current += 1;
	}, [reads]);
	// Bound to the version it opened on, as its cells' indices are.
	const chartStore = useState(createChartStore)[0];
	const [timeWindow, setTimeWindow] = useState<ChartWindow | null>(null);
	// The attribute it opened on, as the cells it writes are: another tab, or Back,
	// can put a second attribute on the page while it is open.
	const [setting, setSetting] = useState<{
		cells: number;
		set: (text: string) => void;
		version: string;
		attribute: string;
	}>();
	const setCells = useMemo(
		() =>
			setting === undefined
				? undefined
				: {
						cells: setting.cells,
						column: {
							kind: "number" as const,
							label: setting.attribute,
							check: cellRefusal,
						},
					},
		[setting],
	);
	// An output is of the saved components, so it shows none of the draft.
	const draftRows = useMemo(
		() =>
			withoutShadowed(
				overlayRows(
					output ? undefined : draft,
					type,
					componentType,
					rows.data?.items ?? [],
					references,
				),
			).filter((row) => row.status !== "deleted"),
		[output, draft, type, componentType, rows.data, references],
	);
	// Any component of the type the draft changes, a cascade from another type's delete
	// included: a change may move one into or out of the matches.
	const touched = useMemo(
		() =>
			overlayRows(
				draft,
				type,
				componentType,
				rows.data?.items ?? [],
				references,
			).some((row) => row.status !== undefined || row.changed.length > 0),
		[draft, type, componentType, rows.data, references],
	);
	const held = output ? outputSeries : inputSeries;
	const holds = useCallback(
		(row: DraftRow) =>
			attribute !== undefined &&
			stepsOf(held, attribute, row.key) !== undefined,
		[held, attribute],
	);
	const seriesCount =
		attribute === undefined
			? 0
			: Object.keys(own(held, attribute) ?? {}).length;
	const filters = useMemo(
		() =>
			description.data === undefined
				? []
				: filterFields(description.data, draftRows, search.filter),
		[description.data, draftRows, search.filter],
	);
	const shownSearch = useMemo(
		() => (output ? { ...search, series: undefined } : search),
		[output, search],
	);
	const matched = useMemo(
		() => matchRows(draftRows, shownSearch, filters, holds),
		[draftRows, shownSearch, filters, holds],
	);
	const page = pageOf(matched, search.page);
	const noun = typeNoun(type);
	const go = (
		update: (search: SeriesSetSearch) => SeriesSetSearch,
		replace = false,
	) => onSearch((latest) => dropEmpty(update(latest)), replace);
	const refine = (change: Partial<SeriesSetSearch>, replace = false) =>
		go(({ page: _page, ...kept }) => ({ ...kept, ...change }), replace);
	const [importing, setImporting] = useState(false);
	// A slow read of an earlier drop must not replace a later drop.
	const lastDrop = useRef<File>(undefined);
	const [loading, setLoading] = useState<{
		file: File;
		version: string | undefined;
	}>();
	// The page stays mounted across types, and an import's columns, like a dropped
	// column, are matched to one type's components: another type closes both, and
	// forgets a drop still being read, before it renders there.
	const [importType, setImportType] = useState(type);
	if (importType !== type) {
		setImportType(type);
		setImporting(false);
		setLoading(undefined);
		lastDrop.current = undefined;
	}
	// The axis stays only while the network is read again at a new version, so an open
	// import keeps its fit until it is matched again; an empty axis read turns Import off.
	const [importSteps, setImportSteps] = useState(timesteps);
	if (atRows.data !== undefined && timesteps !== importSteps)
		setImportSteps(timesteps);
	// A file dropped or pasted on the page, which Import a sheet opens with.
	const [sheet, setSheet] = useState<File>();
	if (reads && (importing || sheet !== undefined || setting !== undefined)) {
		setImporting(false);
		setSheet(undefined);
		setSetting(undefined);
	}
	const openSheet = (file: File) => {
		setSheet(file);
		setImporting(true);
	};
	const savedNames = useMemo(
		() => (rows.data?.items ?? []).map((row) => row.name),
		[rows.data],
	);
	const createdNames = useMemo(
		() =>
			draftRows
				.filter((row) => row.status === "created")
				.map((row) => row.body.name),
		[draftRows],
	);
	const failed =
		(network.data === undefined && network.error) ||
		(description.data === undefined && description.error) ||
		(rows.data === undefined && rows.error) ||
		(index.data === undefined && index.error) ||
		(atRows.data === undefined && atRows.error) ||
		null;
	const loaded =
		network.data !== undefined &&
		description.data !== undefined &&
		rows.data !== undefined &&
		index.data !== undefined &&
		atRows.data !== undefined;
	// A file on an editable page reaches Import a sheet, which says why one cannot fit.
	const canImport =
		!locked && access === "writer" && field !== undefined && loaded;
	// What the board takes as cell edits; a table it cannot take, or one pasted while no
	// board shows, opens Import a sheet.
	const boardPaste = useRef<((text: string) => boolean) | undefined>(undefined);
	const takeSeries = (text: string) => {
		// An open Import keeps its file: a paste is the dialog's or nothing.
		if (importing) return;
		if (boardPaste.current?.(text) !== true) openSheet(pastedFile(text));
	};
	const root = useRef<HTMLDivElement>(null);
	usePastedText(root, canImport ? takeSeries : undefined, true);
	const everyName = useMemo(
		() => new Set([...savedNames, ...draftRows.map((row) => row.body.name)]),
		[savedNames, draftRows],
	);
	const networkFile = useNetworkFileDrop();
	// The one component the filters leave, which a dropped column loads into.
	const one = matched.length === 1 ? matched[0] : undefined;
	const loadTarget = useRef<string | undefined>(undefined);
	useInsertionEffect(() => {
		loadTarget.current =
			one === undefined || field === undefined
				? undefined
				: JSON.stringify([
						project,
						name,
						type,
						field.name,
						one.key,
						createIdOf(record, type, one.key) ?? null,
					]);
	});
	if (reads && loading !== undefined) setLoading(undefined);
	const currentVersion = network.data?.version_id ?? undefined;
	useEffect(() => {
		if (loading === undefined) return;
		// The overview can report a move before the rows do.
		const moved = [rowsVersion, currentVersion].some(
			(seen) => seen !== undefined && seen !== loading.version,
		);
		if (!moved) return;
		setLoading(undefined);
		toast.add({
			title: t`The network moved to another version or time axis, so the file was cleared. Choose it again.`,
			type: "warning",
		});
	}, [loading, rowsVersion, currentVersion, t]);
	const closeLoad = useCallback(() => setLoading(undefined), []);
	const refuseLoad = useCallback((file: File) => {
		setLoading(undefined);
		setSheet(file);
		setImporting(true);
	}, []);
	const axis = useMemo(() => readAxis(timesteps), [timesteps]);
	useWindowDropHandler(
		canImport
			? {
					label: (
						<>
							<WindowDropTitle>
								{t`Drop a CSV to import series into ${typeLabel(type)} · ${field.name}`}
							</WindowDropTitle>
							<WindowDropLine>
								<WindowDropKind>{t`.csv`}</WindowDropKind>
								{t`a timed table of several columns opens Import a sheet`}
							</WindowDropLine>
							<WindowDropLine>
								<WindowDropKind>{t`.csv`}</WindowDropKind>
								{t`one column that fits the axis loads into the filtered component`}
							</WindowDropLine>
						</>
					),
					accept: [".csv"],
					onDrop: (drop) => {
						const [only] = drop.files;
						lastDrop.current = only;
						if (
							only === undefined ||
							drop.files.length !== 1 ||
							drop.entries.some((entry) => entry.isDirectory)
						) {
							networkFile.drop(drop);
							return;
						}
						if (one === undefined) {
							openSheet(only);
							return;
						}
						// The read can outlast the page's editing, or the component it was for.
						const demoted = demotions.current;
						const at = shown.current;
						const target = loadTarget.current;
						void only.text().then((text) => {
							const now = shown.current;
							if (
								lastDrop.current !== only ||
								!now.editable ||
								demotions.current !== demoted ||
								loadTarget.current !== target
							)
								return;
							// A column held at the version it was dropped on is cleared, with a word,
							// once the page has moved on.
							if (isOneColumn(text, axis))
								setLoading({ file: only, version: rowsVersion });
							else if (now.version === at.version) openSheet(only);
						});
					},
				}
			: undefined,
	);

	return (
		<div
			ref={root}
			style={
				{
					"--series-page-height": "calc(100svh - var(--shell-height))",
				} as CSSProperties
			}
			className="flex h-(--series-page-height) flex-col gap-3 overflow-y-auto px-4 py-3.5"
		>
			<div className="flex flex-wrap items-center gap-3">
				<nav
					aria-label={t`Breadcrumb`}
					className="flex items-center gap-1.5 text-foreground-secondary text-sm"
				>
					<Link
						{...tabLinks(project, name, version ?? null).components}
						className="hover:text-foreground"
					>
						{t`Components`}
					</Link>
					<ChevronRight aria-hidden="true" className="size-3.5" />
					<Link
						{...componentTypeLink(project, name, version ?? null, type)}
						className="hover:text-foreground"
					>
						{typeLabel(type)}
					</Link>
					<ChevronRight aria-hidden="true" className="size-3.5" />
					{field === undefined ? (
						<span aria-current="page" className="font-semibold text-foreground">
							{t`Series`}
						</span>
					) : (
						<SeriesPageAttribute
							inputs={pickable}
							outputs={outputs}
							chosen={field.name}
							onChoose={(next) => refine({ attribute: next })}
						/>
					)}
				</nav>
				{readOnly && rows.data !== undefined && (
					<SeriesPageShown
						project={project}
						name={name}
						version={rows.data.version_id}
						runId={output ? (atRows.data?.results_run_id ?? null) : null}
					/>
				)}
				<span className="flex-1" />
				{loaded && attribute !== undefined && (
					<span className="text-foreground-secondary text-sm">
						{t`${i18n.number(seriesCount)} series`}
					</span>
				)}
				{!earlier &&
					!output &&
					!reads &&
					field !== undefined &&
					rows.data !== undefined && (
						<>
							<Button
								disabled={
									behind ||
									!loaded ||
									importSteps.length === 0 ||
									access !== "writer"
								}
								onClick={() => setImporting(true)}
							>
								<Upload />
								{t`Import a sheet`}
							</Button>
							<ImportSheetDialog
								project={project}
								network={name}
								type={type}
								componentType={componentType}
								field={field}
								components={savedNames}
								created={createdNames}
								heldBy={savedSeries}
								part={part}
								ready={loaded}
								current={network.data?.version_id ?? undefined}
								version={rows.data.version_id}
								timesteps={importSteps}
								file={sheet}
								open={importing}
								onOpenChange={(next) => {
									setImporting(next);
									if (!next) setSheet(undefined);
								}}
							/>
							{canImport &&
								one !== undefined &&
								loading !== undefined &&
								loading.version === rowsVersion && (
									<SeriesPageLoad
										key={one.key}
										project={project}
										network={name}
										version={rows.data.version_id}
										type={type}
										field={field}
										row={one}
										savedSteps={stepsOf(inputSeries, field.name, one.key)}
										timesteps={timesteps}
										file={loading.file}
										onRefuse={refuseLoad}
										onClose={closeLoad}
									/>
								)}
						</>
					)}
				{field !== undefined && rows.data !== undefined && (
					<SeriesPageDownload
						project={project}
						network={name}
						type={type}
						componentType={componentType}
						attribute={field.name}
						output={output}
						components={(output ? matched.filter(holds) : matched).map(
							(row) => row.key,
						)}
						version={rows.data.version_id}
						ready={loaded}
						unsaved={!readOnly && (touched || seriesUnsaved(record, type))}
					/>
				)}
			</div>
			<div className="flex flex-wrap items-center gap-3">
				<SeriesPageFilters
					key={type}
					noun={noun}
					filters={filters}
					search={search}
					seriesFilter={!output}
					onChange={refine}
				/>
				{loaded && matched.length > 0 && (
					<SeriesPagePager
						page={page}
						matched={matched.length}
						onPage={(next) =>
							go((latest) => ({ ...latest, page: next > 1 ? next : undefined }))
						}
					/>
				)}
			</div>
			{failed ? (
				<SeriesPanelFailed
					error={failed}
					onRetry={() => {
						if (network.isError) void network.refetch();
						if (description.isError) void description.refetch();
						if (rows.isError) void rows.refetch();
						if (index.isError) void index.refetch();
						if (atRows.isError) void atRows.refetch();
					}}
				/>
			) : !loaded || attribute === undefined ? (
				loaded ? (
					<p className="text-foreground-secondary text-sm">
						{t`No attribute of these ${noun} takes a series.`}
					</p>
				) : (
					<SeriesPageLoading attribute={search.attribute} count={undefined} />
				)
			) : field === undefined ? null : page.rows.length === 0 ? (
				<p className="text-foreground-secondary text-sm">
					{t`No ${noun} match.`}
				</p>
			) : (
				<SeriesPageBoard
					key={`${field.name}/${page.page}/${page.rows.map((row) => row.key).join("\n")}`}
					project={project}
					name={name}
					type={type}
					field={field}
					rows={page.rows}
					version={rows.data.version_id}
					timesteps={timesteps}
					saved={output ? outputSeries : savedSeries}
					part={readOnly ? undefined : part}
					editable={!locked}
					noun={noun}
					run={output ? (atRows.data?.results_run_id ?? null) : null}
					store={chartStore}
					timeWindow={timeWindow}
					onTimeWindow={setTimeWindow}
					shown={shown}
					onSetCells={(cells, set) =>
						setSetting({
							cells,
							set,
							version: rows.data.version_id,
							attribute: field.name,
						})
					}
					names={everyName}
					pastes={boardPaste}
					{...(canImport && { onTimedPaste: takeSeries })}
				/>
			)}
			{/* Above the board, which a change of the page's rows remounts or takes away,
			    so a refusal of what it sets is still told. */}
			{!earlier && !output && !reads && (
				<SetCellsDialog
					target={setCells}
					onClose={() => setSetting(undefined)}
					onSet={(text) => {
						if (setting === undefined) return;
						if (setting.version === rows.data?.version_id && !behind)
							setting.set(text);
						else
							toast.add({
								title: t`The draft moved to another version, so the change was not made.`,
								type: "warning",
							});
					}}
				/>
			)}
		</div>
	);
}

// Any series edit of the type in the draft: the file the server writes holds only saved
// values.
function seriesUnsaved(record: DraftRecord | undefined, type: string): boolean {
	const part = seriesPart(record);
	return (
		changedSeries(part).some((each) => each.type === type) ||
		Object.hasOwn(part?.values ?? {}, type) ||
		Object.hasOwn(part?.removed ?? {}, type)
	);
}

function SeriesPageAttribute({
	inputs,
	outputs,
	chosen,
	onChoose,
}: {
	inputs: readonly FieldDescription[];
	outputs: readonly FieldDescription[];
	chosen: string;
	onChoose: (attribute: string) => void;
}) {
	const { t } = useLingui();
	const items = [...inputs, ...outputs].map((field) => ({
		value: field.name,
		label: field.name,
	}));
	return (
		<Select
			value={chosen}
			items={items}
			onValueChange={(next) => {
				if (next !== null && next !== chosen) onChoose(next);
			}}
		>
			<SelectTrigger
				aria-label={t`Attribute`}
				aria-current="page"
				className="h-7 border-transparent bg-transparent px-1.5 font-semibold text-foreground hover:border-border hover:bg-card"
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function SeriesPageShown({
	project,
	name,
	version,
	runId,
}: {
	project: string;
	name: string;
	version: string;
	// The solve that wrote an output; null for an input.
	runId: string | null;
}) {
	const { t, i18n } = useLingui();
	const number = useVersionNumber(project, name, version);
	const numberText = number === undefined ? undefined : i18n.number(number);
	const text =
		runId === null
			? numberText === undefined
				? undefined
				: t`Version ${numberText}`
			: numberText === undefined
				? t`Output of run ${shortId(runId)}`
				: t`Output of run ${shortId(runId)}, version ${numberText}`;
	return (
		<>
			<Badge variant="secondary">{t`Read-only`}</Badge>
			{text !== undefined && (
				<span className="text-foreground-secondary text-sm">{text}</span>
			)}
		</>
	);
}

function SeriesPagePager({
	page,
	matched,
	onPage,
}: {
	page: SetPage;
	matched: number;
	onPage: (page: number) => void;
}) {
	const { t, i18n } = useLingui();
	const of = i18n.number(matched);
	const label = (first: string, last: string) => t`${first}–${last} of ${of}`;
	const shown = label(
		i18n.number(page.first + 1),
		i18n.number(page.first + page.rows.length),
	);
	const widest = label(of, of);
	return (
		<div className="flex shrink-0 items-center gap-1.5 text-foreground-secondary text-sm">
			{/* The twin is the widest label, so paging never resizes the filter bar. */}
			<span className="me-1 grid text-end tabular-nums">
				<span className="col-start-1 row-start-1">{shown}</span>
				{widest !== shown && (
					<span aria-hidden className="invisible col-start-1 row-start-1">
						{widest}
					</span>
				)}
			</span>
			<Button
				variant="outline"
				size="icon-sm"
				aria-label={t`Previous page`}
				disabled={page.page === 1}
				onClick={() => onPage(page.page - 1)}
			>
				<ChevronLeft />
			</Button>
			<Button
				variant="outline"
				size="icon-sm"
				aria-label={t`Next page`}
				disabled={page.page === page.pages}
				onClick={() => onPage(page.page + 1)}
			>
				<ChevronRight />
			</Button>
		</div>
	);
}

function SeriesPageLoading({
	attribute,
	count,
}: {
	attribute: string | undefined;
	count: number | undefined;
}) {
	const { t, i18n } = useLingui();
	return (
		<Card className="flex flex-col gap-3 px-4 py-3.5">
			<div className="flex items-center gap-2.5">
				{attribute !== undefined && (
					<span className="font-semibold">{attribute}</span>
				)}
				<span role="status" className="text-foreground-secondary text-sm">
					{count === undefined
						? t`Loading…`
						: t`Loading ${i18n.number(count)} series…`}
				</span>
				<span className="flex-1" />
				<Skeleton className="h-7 w-42.5 rounded-lg" />
			</div>
			<div aria-busy className="flex flex-col gap-3">
				<Skeleton className="h-35 rounded-lg" />
				<Skeleton className="h-24 rounded-lg" />
			</div>
		</Card>
	);
}

function SeriesPageBoard({
	project,
	name,
	type,
	field,
	rows,
	version,
	timesteps,
	saved: savedHeld,
	part,
	editable,
	noun,
	run,
	store,
	timeWindow,
	onTimeWindow,
	onSetCells,
	shown,
	names,
	pastes,
	onTimedPaste,
}: {
	project: string;
	name: string;
	type: string;
	field: FieldDescription;
	rows: readonly DraftRow[];
	version: string;
	timesteps: readonly string[];
	// The series the version holds: only these are read.
	saved: TypeSeries;
	part: SeriesDraft | undefined;
	editable: boolean;
	noun: string;
	run: string | null;
	// Held by the page, so the window stays as the pager or a filter changes the board.
	store: ChartStore;
	timeWindow: ChartWindow | null;
	onTimeWindow: (window: ChartWindow | null) => void;
	onSetCells: (cells: number, set: (text: string) => void) => void;
	shown: { current: ShownPage };
	names: ReadonlySet<string>;
	pastes: { current: ((text: string) => boolean) | undefined };
	onTimedPaste?: (text: string) => void;
}) {
	const { t, i18n } = useLingui();
	const output = field.is_output;
	const holders = useMemo(
		() =>
			rows.flatMap((row) =>
				row.status !== "created" &&
				stepsOf(savedHeld, field.name, row.key) !== undefined &&
				seriesAt(part?.removed, {
					type,
					attribute: field.name,
					component: row.key,
				}) === undefined
					? [row.key]
					: [],
			),
		[rows, savedHeld, part, type, field.name],
	);
	const reading = useMemo(() => new Set(holders), [holders]);
	const read = useQuery({
		...seriesSetQueryOptions({
			project,
			network: name,
			type,
			attribute: field.name,
			components: holders,
			version,
			steps: timesteps.length,
			output,
			run,
		}),
		enabled: holders.length > 0,
		// The grid stays through a change of the components read, such as another tab's
		// removal, while what it read still covers them.
		placeholderData: (previous) =>
			previous?.version_id === version &&
			holders.every((key) => Object.hasOwn(previous.series, key))
				? previous
				: undefined,
	});
	const labels = read.data?.timesteps ?? timesteps;
	const columns = useMemo((): SeriesPageColumn[] => {
		const colours = seriesColours(rows.length);
		return rows.map((row, at) => {
			const address = { type, attribute: field.name, component: row.key };
			// The data kept while a new set loads may hold a series no longer read.
			const saved = reading.has(row.key)
				? own(read.data?.series, row.key)
				: undefined;
			const cells = seriesAt(part?.changes, address);
			const values = seriesAt(part?.values, address);
			const under =
				values === undefined ? saved : Array.from(values, extendedFloat);
			// A series the draft removes leaves the attribute unset, never its static value.
			const fallback =
				output || seriesAt(part?.removed, address) !== undefined
					? undefined
					: fallbackOf(field, row.body[field.name]);
			return {
				row,
				colour: colours[at] ?? "var(--brand)",
				held: under !== undefined || cells !== undefined,
				saved,
				cells,
				replacement: values,
				versionHolds:
					row.status !== "created" &&
					stepsOf(savedHeld, field.name, row.key) !== undefined,
				fallback,
				staticValue: output
					? undefined
					: fallbackOf(field, row.body[field.name]),
				shown:
					under === undefined && cells === undefined
						? editedSeries(undefined, labels.length, fallback, {})
						: editedSeries(
								under,
								under?.length ?? labels.length,
								fallback,
								cells ?? {},
							),
			};
		});
	}, [
		rows,
		type,
		field,
		read.data,
		part,
		labels.length,
		output,
		reading,
		savedHeld,
	]);
	const chartSeries = useMemo(
		(): SeriesChartSeries[] =>
			columns.map(({ row, held: isHeld, saved, shown, fallback }) => {
				const now = Float64Array.from(shown, asNumber);
				const component = row.body.name;
				if (!isHeld)
					return {
						label:
							fallback === undefined ? component : t`${component} (static)`,
						saved: now,
						dashed: true,
					};
				const before =
					saved === undefined ? undefined : Float64Array.from(saved, asNumber);
				return {
					label: row.body.name,
					...(before !== undefined && { saved: before }),
					...((before === undefined ||
						before.some((value, at) => !Object.is(value, now[at]))) && {
						draft: { values: now },
					}),
				};
			}),
		[columns, t],
	);

	const [hovered, setHovered] = useState<{ from: number; to: number } | null>(
		null,
	);
	const hover = useCallback(
		(from: number | null, to?: number) =>
			setHovered(from === null ? null : { from, to: to ?? from + 1 }),
		[],
	);
	const [selected, setSelected] = useState<{ from: number; to: number }>();
	// A range's rows are contiguous timesteps, so its ends bound it.
	const select = useCallback((range: CellRange | undefined) => {
		const first = range?.rowIds[0];
		const last = range?.rowIds.at(-1);
		const next =
			first === undefined || last === undefined
				? undefined
				: {
						from: Math.min(Number(first), Number(last)),
						to: Math.max(Number(first), Number(last)) + 1,
					};
		setSelected((prev) =>
			prev?.from === next?.from && prev?.to === next?.to ? prev : next,
		);
	}, []);
	const grid = useRef<DataGridHandle>(null);
	// Before the grid takes columns without editors, which an open editor would outlive.
	useLayoutEffect(() => {
		if (!editable) grid.current?.cancelEdit();
	}, [editable]);
	const start = timeWindow?.offset ?? 0;
	const end = timeWindow
		? timeWindow.offset + timeWindow.length
		: labels.length;
	useEffect(() => {
		if (hovered === null || hovered.from < start || hovered.from >= end) return;
		// The bucket's last hour first, so the bucket shows from its first hour down.
		grid.current?.scrollToRow(String(Math.min(hovered.to, end) - 1));
		grid.current?.scrollToRow(String(hovered.from));
	}, [hovered, start, end]);

	// As the design does, a selection of the whole window shades nothing.
	const shade =
		selected && (selected.from > start || selected.to < end)
			? selected
			: undefined;

	const one = rows.length === 1 ? rows[0] : undefined;
	const beside = rows.length <= BESIDE;
	const title =
		one === undefined ? field.name : t`${field.name} · ${one.body.name}`;
	const label =
		one === undefined
			? t`${field.name} of the ${i18n.number(rows.length)} ${noun} on this page`
			: t`${field.name} of ${one.body.name}`;
	// Read as the grid reads it, so both show one instant; a label that is no timestep,
	// such as `peak`, is shown as it is.
	const labelAt = (position: number) => {
		const text = labels[position] ?? "";
		const [, date, time] = APP_LABEL.exec(timestepLabel(text)) ?? [];
		// A date or time the calendar does not hold, such as 30 February or 25:00, is
		// shown as written.
		const at = date === undefined ? undefined : labelInstant(`${date}T${time}`);
		if (at === undefined) return text;
		const day = i18n.date(new Date(at), {
			day: "numeric",
			month: "short",
			timeZone: "UTC",
		});
		return `${day} ${time}`;
	};
	const count = labels.length;
	const shownCount = i18n.number(end - start);
	const from = labelAt(start);
	const to = labelAt(end - 1);
	const extent =
		end <= start
			? plural(count, { one: "# timestep", other: "# timesteps" })
			: timeWindow === null
				? plural(count, {
						one: `# timestep · ${from} to ${to}`,
						other: `# timesteps · ${from} to ${to}`,
					})
				: plural(count, {
						one: `${shownCount} of # timestep · ${from} to ${to}`,
						other: `${shownCount} of # timesteps · ${from} to ${to}`,
					});

	if (read.isError)
		return (
			<SeriesPanelFailed
				error={read.error}
				onRetry={() => void read.refetch()}
			/>
		);
	if (holders.length > 0 && read.data === undefined)
		return <SeriesPageLoading attribute={field.name} count={holders.length} />;

	return (
		<ChartStoreContext value={store}>
			<div
				className={cn(
					"flex min-h-0 flex-1 gap-3",
					beside ? "flex-col lg:flex-row" : "flex-col",
				)}
			>
				<Card
					role="region"
					aria-label={label}
					className={cn(
						"flex min-w-0 flex-col gap-2 px-4 pt-3 pb-2.5",
						beside ? "flex-1" : "shrink-0",
					)}
				>
					<div className="flex items-center gap-2.5">
						<span className="font-semibold">{title}</span>
						<span className="flex-1" />
						<ChartTimeWindow labels={labels} />
					</div>
					<SeriesChart
						title={label}
						unit={field.unit}
						labels={labels}
						series={chartSeries}
						height={beside ? BESIDE_HEIGHT : STACKED_HEIGHT}
						timeWindowControl={false}
						onWindowChange={onTimeWindow}
						onHover={hover}
						shade={shade}
					/>
				</Card>
				<Card
					role="region"
					aria-label={
						one === undefined ? t`Values` : t`Values of ${one.body.name}`
					}
					className={cn(
						"flex min-h-72 flex-col gap-0 overflow-hidden p-0",
						beside
							? one === undefined
								? "lg:w-125 lg:flex-none"
								: "lg:w-95 lg:flex-none"
							: "flex-1",
					)}
				>
					{beside && (
						<div className="flex h-11 shrink-0 items-center border-b px-3.5 text-foreground-secondary text-sm">
							{extent}
						</div>
					)}
					<SeriesPageValues
						ref={grid}
						project={project}
						network={name}
						type={type}
						field={field}
						labels={labels}
						start={start}
						end={end}
						columns={columns}
						version={version}
						part={part}
						editable={editable}
						hovered={hovered}
						compact={beside}
						onReveal={() => store.getState().zoom(null)}
						onSetCells={onSetCells}
						shown={shown}
						names={names}
						pastes={pastes}
						{...(onTimedPaste && { onTimedPaste })}
						onCellRangeChange={select}
					/>
				</Card>
			</div>
		</ChartStoreContext>
	);
}
