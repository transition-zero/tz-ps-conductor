import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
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
import { ColumnChooser } from "@/features/components/column-chooser";
import { ComponentGrid } from "@/features/components/component-grid";
import { ExportMenu } from "@/features/components/export-menu";
import { ResultsBanner } from "@/features/components/results-banner";
import { ResultsSwitch } from "@/features/components/results-switch";
import { TypeList } from "@/features/components/type-list";
import { TypeSwitcher } from "@/features/components/type-switcher";
import { useColumnChoice } from "@/features/components/use-column-choice";
import type { EditScope } from "@/features/components/use-edit-scope";
import { useResultsShown } from "@/features/components/use-results-shown";
import { useTypeList } from "@/features/components/use-type-list";
import {
	defaultColumns,
	gridFields,
	inDeclaredOrder,
	outputKeysOf,
	outputsBeside,
	readOnlyNames,
	type TypeSeries,
	withOutputs,
} from "@/features/components/utils";
import {
	type DraftRow,
	editField,
	editFields,
	overlayRows,
	revertField,
	revertFields,
} from "@/features/drafts/draft";
import { draftKey, updateDraft } from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftUndo, watchStep } from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { type BatchRefusal, singular } from "@/features/drafts/utils";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { ReadFailed } from "@/features/networks/read-failed";
import { typeLabel, typeSingularLabel } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	CopyIcon,
	DownloadIcon,
	PanelLeftCloseIcon,
	PanelLeftIcon,
	SearchIcon,
	Trash2Icon,
	XIcon,
} from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

export function componentRowsQueryOptions(
	project: string,
	name: string,
	type: string,
	version?: string,
) {
	return getListComponentsQueryOptions(project, name, type, {
		outputs: true,
		...(version === undefined ? {} : { version }),
	});
}

export function componentTypeQueryOptions(framework: string, type: string) {
	return getGetFrameworkComponentTypeQueryOptions(framework, type, {
		descriptions: true,
	});
}

// Read at the version the rows came from, so a version landing between the two reads
// cannot pair one version's rows with another's series.
export function componentSeriesQueryOptions(
	project: string,
	name: string,
	version: string,
) {
	return getGetNetworkSeriesIndexQueryOptions(project, name, { version });
}

const NO_SERIES: TypeSeries = {};
const NO_ROWS: ComponentBody[] = [];
const NO_REFUSALS: readonly BatchRefusal[] = [];
const NO_TICKS: string[] = [];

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
	const [quickFilter, setQuickFilter] = useState("");
	const [shown, setShown] = useState<number>();
	const [ticked, setTicked] = useState(NO_TICKS);
	const [shownTicked, setShownTicked] = useState(NO_TICKS);
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const framework = network.data?.framework ?? "";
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
	const router = useRouter();
	// The history's search, not the router's location: that one is re-written from the
	// parsed values, which turns a typed `1e3` into `1000`.
	const typed = useRouterState({
		select: () => router.history.location.search,
	});
	const only = useMemo(() => new Set(readOnlyNames(typed)), [typed]);
	const rowFilter = useCallback(
		(row: DraftRow) => only.has(row.body.name),
		[only],
	);
	const counts = network.data?.component_counts ?? {};
	const summary = types.data?.items.find((each) => each.url_token === type);
	const label = typeLabel(type);
	const lower = label.toLowerCase();
	// A read that failed again after it once answered keeps what it answered.
	const error =
		(rows.data === undefined && rows.error) ||
		(description.data === undefined && description.error) ||
		(seriesIndex.data === undefined && seriesIndex.error) ||
		null;
	const listHidden = useTypeList((state) => state.hidden);
	const toggleList = useTypeList((state) => state.toggleHidden);
	const loaded =
		rows.data !== undefined &&
		description.data !== undefined &&
		seriesIndex.data !== undefined;
	const items = rows.data?.items ?? NO_ROWS;
	const draft = useDraft(project, name);
	const held = useSaveVersion(
		(state) => state.refused[draftKey(project, name)] ?? NO_REFUSALS,
	);
	const refusals = useMemo(
		() =>
			version !== undefined || draft === undefined
				? NO_REFUSALS
				: held.filter((each) => each.entry.type === type),
		[held, version, draft, type],
	);
	const focus = useSaveVersion((state) => state.focus);
	const focusCell = useMemo(
		() =>
			version === undefined &&
			focus?.project === project &&
			focus.name === name &&
			focus.type === type
				? { rowId: focus.key, colId: focus.field }
				: undefined,
		[focus, version, project, name, type],
	);
	const componentType = summary?.component_type ?? "";
	// An earlier version shows what it saved, without the draft.
	const draftRows = useMemo(
		() =>
			overlayRows(
				version === undefined ? draft : undefined,
				type,
				componentType,
				items,
			),
		[draft, version, type, componentType, items],
	);
	const drafted = useMemo(
		() =>
			new Set(
				draftRows.flatMap((row) => (row.status === undefined ? [] : [row.key])),
			),
		[draftRows],
	);
	// A remounted grid reports no selection, so a tick on a row a refresh removed would
	// linger and hold the menu's Delete off the range. A row a filter hides is loaded.
	const loadedRows = rows.data === undefined ? undefined : draftRows;
	useEffect(() => {
		if (loadedRows === undefined) return;
		const keys = new Set(loadedRows.map((row) => row.key));
		const prune = (current: string[]) => {
			const kept = current.filter((key) => keys.has(key));
			return kept.length === current.length ? current : kept;
		};
		setTicked(prune);
		setShownTicked(prune);
	}, [loadedRows]);
	const indexed = seriesIndex.data?.series;
	const series =
		indexed !== undefined && Object.hasOwn(indexed, type)
			? (indexed[type] ?? NO_SERIES)
			: NO_SERIES;
	const fields = useMemo(
		() =>
			description.data === undefined
				? []
				: gridFields(description.data, items, series),
		[description.data, items, series],
	);
	const solved = rows.data?.outputs?.status === "succeeded";
	const outputs = useMemo(
		() => outputsBeside(rows.data?.outputs, drafted),
		[rows.data?.outputs, drafted],
	);
	const withResults = useMemo(
		() =>
			description.data === undefined
				? []
				: withOutputs(
						description.data,
						fields,
						outputKeysOf(rows.data?.outputs),
					),
		[description.data, fields, rows.data?.outputs],
	);
	const [resultsShown, showResults] = useResultsShown(
		`${project}/${name}/${version ?? ""}/${type}`,
		solved,
	);
	const shownFields = resultsShown ? withResults : fields;
	const shownSeries = useMemo(
		() => ({ ...outputs.series, ...series }),
		[outputs.series, series],
	);
	const listed = useMemo(
		() =>
			description.data === undefined
				? []
				: inDeclaredOrder(description.data, shownFields),
		[description.data, shownFields],
	);
	const defaults = useMemo(
		() =>
			new Set([
				...defaultColumns(fields, items, series),
				...withResults
					.filter((each) => each.is_output && each.default_rank !== null)
					.map((each) => each.name),
			]),
		[fields, withResults, items, series],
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
	const [visible, choose] = useColumnChoice(framework, type, defaults, pinned);
	const base = rows.data?.version_id;
	const typeItems = types.data?.items;
	const editing = useMemo((): EditScope | undefined => {
		if (version !== undefined || base === undefined) return undefined;
		const clear = (row: DraftRow, field: string) =>
			useSaveVersion
				.getState()
				.clearRefusal(draftKey(project, name), type, row.key, field);
		const write = (change: Parameters<typeof updateDraft>[3]) =>
			useDraftUndo
				.getState()
				.undoable(project, name, () =>
					updateDraft(project, name, base, change),
				);
		return {
			key: JSON.stringify([project, name, type, base]),
			project,
			name,
			tokens: new Map(
				(typeItems ?? []).map((each) => [each.component_type, each.url_token]),
			),
			fields: shownFields,
			edit: (row, field, value) => {
				clear(row, field);
				write((current) =>
					editField(current, { type, name: row.key }, field, value, row.saved),
				);
			},
			revert: (row, field) => {
				clear(row, field);
				write((current) =>
					revertField(current, { type, name: row.key }, field),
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
				write((current) => revertFields(current, type, reverts));
			},
			editCells: (writes) => {
				useSaveVersion.getState().clearRefusals(
					draftKey(project, name),
					type,
					writes.map(({ row, field }) => ({ name: row.key, field })),
				);
				const step = write((current) =>
					editFields(
						current,
						type,
						writes.map(({ row, field, value }) => ({
							name: row.key,
							field,
							value,
							saved: row.saved,
						})),
					),
				);
				return step === undefined
					? undefined
					: {
							undo: () => useDraftUndo.getState().undoStep(project, name, step),
							onStale: (listener) => watchStep(project, name, step, listener),
						};
			},
		};
	}, [version, base, project, name, typeItems, shownFields, type]);
	// A row carries its component type while the type list is read again.
	const noun = useMemo(() => {
		const kind = componentType || (items[0]?.component_type ?? "");
		return {
			one: typeSingularLabel(type)?.toLowerCase() ?? (singular(kind) || lower),
			other: lower,
		};
	}, [type, componentType, items, lower]);
	const exportTicked = () => {
		const handle = grid.current;
		if (handle === null) return;
		handle.exportCsv({
			fileName: `${type}-selected`,
			allColumns: false,
			onlySelected: true,
		});
		toast.add({
			title: plural(shownTicked.length, {
				one: "Exported # selected row as CSV",
				other: "Exported # selected rows as CSV",
			}),
			type: "success",
		});
	};
	const gridShown = !error && loaded;
	const shownRows = shown ?? items.length;
	const onlyCount = i18n.number(only.size);
	const exportCsv = (allColumns: boolean) => {
		const narrowed = shownRows < items.length;
		grid.current?.exportCsv({
			fileName: narrowed ? `${type}-filtered` : type,
			allColumns,
		});
		const of = i18n.number(items.length);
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
		<Card
			aria-labelledby={title}
			aria-busy={!error && !loaded}
			className="min-h-0 flex-1"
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
						<span aria-hidden className="mx-0.5 w-px self-stretch bg-border" />
					</div>
					<h1 id={title} className="flex min-w-0 items-center">
						<TypeSwitcher
							project={project}
							name={name}
							version={version ?? null}
							type={type}
							declared={types.data?.items ?? []}
							counts={counts}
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
							{t`Only ${onlyCount} of ${label}`}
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
					{withResults.length > fields.length && (
						<ResultsSwitch shown={resultsShown} onChange={showResults} />
					)}
					<ColumnChooser
						fields={listed}
						visible={visible}
						disabled={!loaded}
						onChange={choose}
						onResetWidths={() => grid.current?.resetColumnWidths()}
					/>
					<span aria-hidden className="h-5 w-px bg-border" />
					<ExportMenu
						shown={shownRows}
						total={items.length}
						shownColumns={
							shownFields.filter((each) => visible.has(each.name)).length
						}
						allColumns={shownFields.length}
						disabled={!loaded}
						onExport={exportCsv}
					/>
				</div>
			</div>
			{version === undefined && loaded && (
				<ResultsBanner
					project={project}
					name={name}
					type={type}
					current={network.data?.version_id}
					solved={solved}
				/>
			)}
			{error ? (
				<ReadFailed
					title={t`${label} could not be read`}
					error={error}
					onRetry={() => {
						if (rows.isError) void rows.refetch();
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
					fields={shownFields}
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
					focusCell={focusCell}
					outputs={outputs.values}
					quickFilter={quickFilter}
					rowFilter={only.size > 0 ? rowFilter : undefined}
					onShownChange={setShown}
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
						</div>
					}
				/>
			)}
			{gridShown && editing !== undefined && (
				<SelectionBar
					count={shownTicked.length}
					onClear={() => setTicked(NO_TICKS)}
				>
					<SelectionBarAction disabled>
						<CopyIcon />
						{t`Duplicate`}
					</SelectionBarAction>
					<SelectionBarAction onClick={exportTicked}>
						<DownloadIcon />
						{t`Export selected`}
					</SelectionBarAction>
					<SelectionBarAction variant="destructive" disabled>
						<Trash2Icon />
						{t`Delete`}
					</SelectionBarAction>
				</SelectionBar>
			)}
		</Card>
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
