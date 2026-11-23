import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type CSSProperties,
	useCallback,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { DataGridHandle } from "@/components/data-grid";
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
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	componentTypeQueryOptions,
	defaultColumns,
	defaultOutputs,
	gridFields,
	inDeclaredOrder,
	outputKeysOf,
	outputSeriesOf,
	outputValuesBeside,
	readOnlyNames,
	type TypeSeries,
	withOutputs,
} from "@/features/components/utils";
import {
	type DraftRow,
	editField,
	overlayRows,
	revertField,
	rowCreate,
} from "@/features/drafts/draft";
import { updateDraft } from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { ReadFailed } from "@/features/networks/read-failed";
import { typeLabel, typeNoun } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	PanelLeftCloseIcon,
	PanelLeftIcon,
	SearchIcon,
	XIcon,
} from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

const NO_SERIES: TypeSeries = {};
const NO_ROWS: ComponentBody[] = [];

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
	const lower = typeNoun(type);
	// A read that failed again after it once answered keeps what it answered.
	const error =
		(rows.data === undefined && rows.error) ||
		(description.data === undefined && description.error) ||
		(seriesIndex.data === undefined && seriesIndex.error) ||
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
	// An earlier version shows what it saved, without the draft.
	const draft = useDraft(project, name, version === undefined);
	const componentType = summary?.component_type ?? "";
	const draftRows = useMemo(
		() => overlayRows(draft, type, componentType, items),
		[draft, type, componentType, items],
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
	const held = current?.held;
	const series =
		held !== undefined && Object.hasOwn(held, type)
			? (held[type] ?? NO_SERIES)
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
	const withResults = useMemo(
		() =>
			description.data === undefined
				? []
				: withOutputs(description.data, fields, outputKeysOf(current?.outputs)),
		[description.data, fields, current?.outputs],
	);
	const hasOutputs = withResults.length > fields.length;
	const [resultsShown, showResults] = useResultsShown(solved);
	const shownFields = resultsShown ? withResults : fields;
	const shownSeries = useMemo(
		() => ({ ...outputSeries, ...series }),
		[outputSeries, series],
	);
	const listed = useMemo(
		() =>
			description.data === undefined
				? []
				: inDeclaredOrder(description.data, shownFields),
		[description.data, shownFields],
	);
	const defaultsFor = useCallback(
		(inputs: ReadonlySet<string>) =>
			description.data === undefined
				? []
				: defaultOutputs(description.data, withResults, inputs),
		[description.data, withResults],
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
	const [visible, choose] = useColumnChoice(framework, type, defaults, pinned, {
		names: outputNames,
		inView: resultsShown,
		defaultsFor,
	});
	const base = current?.version;
	const typeItems = types.data?.items;
	const editing = useMemo((): EditScope | undefined => {
		if (version !== undefined || base === undefined) return undefined;
		const write = (change: Parameters<typeof updateDraft>[3]) =>
			useDraftUndo
				.getState()
				.undoable(project, name, () =>
					updateDraft(project, name, base, change),
				);
		return {
			project,
			name,
			framework,
			type,
			tokens: new Map(
				(typeItems ?? []).map((each) => [each.component_type, each.url_token]),
			),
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
					return editField(record, key, field, value, row.saved);
				}),
			revert: (row, field) =>
				write((record) => revertField(record, { type, name: row.key }, field)),
		};
	}, [version, base, project, name, framework, typeItems, shownFields, type]);
	const shownRows = view?.count ?? draftRows.length;
	const narrowed = view?.filtered ?? false;
	// The export writes `name` too, which `fields` never holds.
	const shownColumnCount =
		1 + shownFields.filter((each) => visible.has(each.name)).length;
	const allColumnCount = 1 + shownFields.length;
	const onlyCount = i18n.number(only.size);
	const exportCsv = (allColumns: boolean) => {
		if (grid.current === null) return;
		grid.current.exportCsv({
			fileName: narrowed ? `${type}-filtered` : type,
			allColumns,
		});
		const of = i18n.number(draftRows.length);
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
						total={draftRows.length}
						filtered={narrowed}
						shownColumns={shownColumnCount}
						allColumns={allColumnCount}
						disabled={!showsGrid}
						onExport={exportCsv}
					/>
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
						// The series' version may have gone, and the rows read the current one.
						if (rows.isError || seriesIndex.isError) void rows.refetch();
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
					outputs={outputValues}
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
						</div>
					}
				/>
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
