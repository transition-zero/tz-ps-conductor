import { CursorTextIcon } from "@phosphor-icons/react";
import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { cn } from "cn";
import { useMemo, useState } from "react";
import { isSeriesCapable } from "#/features/components/grid/grid-fields";
import { SetCellsDialog } from "#/features/components/grid/set-cells-dialog";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import {
	singular,
	typeLabel,
	typeMaps,
} from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	type CellRange,
	cellsOf,
	DataGrid,
	type DataGridColumn,
	type DataGridMenuItem,
	type GridCell,
} from "#/lib/data-grid";
import { formatCount, plural } from "#/lib/format-number";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { getGetNetworkSuspenseQueryOptions } from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Badge } from "#/ui/components/badge";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { readValue } from "./csv";
import {
	CELL_CLASSES,
	type Column,
	rowId,
	SeriesCellEditor,
	SeriesEditContext,
	type TimestepRow,
	timestepRows,
	ValueCell,
} from "./series-cells";
import {
	badCells,
	changedSeries,
	fallbackOf,
	type SeriesCells,
} from "./series-draft";
import { SeriesDraftBar } from "./series-draft-bar";
import { useSeriesDraft } from "./series-draft-store";
import { CellProblems } from "./series-grid-tools";
import { attributeSeriesQueryOptions, versionParams } from "./series-read";
import { isReadOnly, ReadOnlyBadge, ShownVersion } from "./shown-version";
import { useSeriesCellEditing } from "./use-series-cell-editing";
import {
	DownloadAllButton,
	UploadAllButton,
	WideTemplateButton,
	wideTemplate,
} from "./wide-series-actions";

// Without `version`, the network's current version.
export interface SeriesGridSearch {
	version?: string;
}

export function readSeriesGridSearch(
	search: Record<string, unknown>,
): SeriesGridSearch {
	return typeof search.version === "string" ? { version: search.version } : {};
}

export async function loadSeriesGridPage(
	queryClient: QueryClient,
	project: string,
	network: string,
	type: string,
	attribute: string,
	version?: string,
): Promise<void> {
	try {
		const [{ framework }] = await Promise.all([
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(
					project,
					network,
					versionParams(version),
				),
			),
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(project, network),
			),
		]);
		const types = await queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		);
		if (!types.items.some((item) => item.url_token === type)) {
			throw notFound();
		}
		const [description, rows] = await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, network, type, version),
			),
		]);
		const field = description.fields.find((item) => item.name === attribute);
		if (
			field === undefined ||
			!(isSeriesCapable(field) || isOutputSeries(field))
		) {
			throw notFound();
		}
		void queryClient.prefetchQuery(
			attributeSeriesQueryOptions(
				{ project, network, type, attribute, version },
				rows.items.length,
				field.is_output,
			),
		);
	} catch (error) {
		throw notFoundFrom(error, { project, network });
	}
}

const isOutputSeries = (field: FieldDescription) =>
	field.is_output && field.series_support !== "none";

const NO_EDITS: Record<string, SeriesCells> = {};

export function SeriesGridPage({
	project,
	network,
	type,
	attribute,
	version,
}: {
	project: string;
	network: string;
	type: string;
	attribute: string;
	version?: string;
}) {
	const { data: networkRead } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network, versionParams(version)),
	);
	const { data: current } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network),
	);
	const { framework } = networkRead;
	const { data: description } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const { data: saved } = useSuspenseQuery(
		componentRowsQueryOptions(project, network, type, version),
	);
	const field = description.fields.find((item) => item.name === attribute);
	const readOnly =
		field === undefined ||
		isReadOnly(field, networkRead.version_id, current.version_id);
	const series = useQuery(
		attributeSeriesQueryOptions(
			{ project, network, type, attribute, version },
			saved.items.length,
			field?.is_output,
		),
	);
	const loaded = useSeriesDraft(project, network);
	const draft = loaded?.draft;
	const edits =
		(readOnly ? undefined : draft?.changes[type]?.[attribute]) ?? NO_EDITS;
	const typeNames = useMemo(() => typeMaps(types.items).names, [types]);

	const held = series.data;
	const sources = useMemo<Column[]>(
		() =>
			field === undefined
				? []
				: saved.items.map((body) => ({
						component: body.name,
						held: held?.series[body.name],
						fallback: field.is_output
							? undefined
							: fallbackOf(field, body[attribute]),
					})),
		[field, saved, held, attribute],
	);
	const rows = useMemo(
		() => timestepRows(held?.timesteps ?? [], sources, edits),
		[held, sources, edits],
	);
	const base = held?.version_id;
	const { history, write, clear, fillDown, editScope, names } =
		useSeriesCellEditing({
			project,
			network,
			type,
			attribute,
			base,
			draft,
			rows,
			sources,
		});
	const columns = useMemo<DataGridColumn<TimestepRow>[]>(
		() => [
			{
				colId: "timestep",
				headerName: "Timestep",
				valueGetter: ({ data }) => data?.label,
				pinned: "left",
				width: 190,
				cellClass: "font-mono text-[0.8rem] text-muted-foreground",
			},
			...sources.map(
				({ component, held }): DataGridColumn<TimestepRow> => ({
					colId: component,
					headerName: component,
					headerSubtitle: [
						field?.unit ?? undefined,
						held === undefined ? "no series" : undefined,
					]
						.filter(Boolean)
						.join(" · "),
					valueGetter: ({ data }) => data?.cells[component]?.text,
					cellRenderer: ValueCell,
					numeric: true,
					sortable: false,
					width: 180,
					editable: !readOnly,
					...(readOnly ? {} : { editor: SeriesCellEditor }),
					cellClass: (row) =>
						cn(row && CELL_CLASSES[row.cells[component]?.state ?? "empty"]),
				}),
			),
		],
		[sources, field, readOnly],
	);

	const labelList = held?.timesteps ?? [];
	const [goTo, setGoTo] = useState<GridCell>();
	const [setting, setSetting] = useState<CellRange>();
	const menuItems = (range: CellRange): DataGridMenuItem[] =>
		readOnly
			? []
			: [
					{
						label: "Set selected cells…",
						icon: <CursorTextIcon />,
						onSelect: () => setSetting(range),
					},
				];
	const problems = badCells(edits);
	const elsewhere =
		changedSeries(draft).reduce(
			(count, { cells }) =>
				count +
				Object.values(cells).filter((text) => readValue(text) === undefined)
					.length,
			0,
		) - problems.length;

	const editedCount = Object.values(edits).reduce(
		(count, cells) => count + Object.keys(cells).length,
		0,
	);
	const labels = held?.timesteps.length ?? networkRead.timesteps?.length ?? 0;

	return (
		<>
			{draft !== undefined && !readOnly && (
				<SeriesDraftBar
					network={networkRead}
					draft={draft}
					typeNames={typeNames}
					history={history}
				/>
			)}
			<PageBody>
				<PageHeader>
					<PageHeaderHeading>
						<PageHeaderTitle className="flex items-baseline gap-2">
							<Mono>{attribute}</Mono>{" "}
							<span className="font-normal text-base text-muted-foreground">
								by timestep,{" "}
								{plural(
									saved.items.length,
									singular(description.component_type),
									typeLabel(type),
								)}
							</span>
						</PageHeaderTitle>
						<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
							<Link
								to="/projects/$project/networks/$name"
								params={{ project, name: network }}
								className="text-link"
							>
								{network}
							</Link>
							<Badge
								variant="outline"
								className="font-mono"
								render={
									<Link
										to="/projects/$project/networks/$name/components/$type"
										params={{ project, name: network, type }}
									/>
								}
							>
								{type}
							</Badge>
							<span>
								{[field?.unit, `${formatCount(labels)} timesteps`]
									.filter(Boolean)
									.join(" · ")}
							</span>
							{readOnly && (
								<>
									<ReadOnlyBadge />
									{networkRead.version_id != null && (
										<ShownVersion
											project={project}
											network={network}
											versionId={networkRead.version_id}
										/>
									)}
								</>
							)}
						</PageHeaderSubtitle>
					</PageHeaderHeading>
				</PageHeader>
				{series.isError ? (
					<Alert variant="destructive">
						<AlertTitle>Could not read the series.</AlertTitle>
						<AlertDescription>
							{readProblem(series.error)?.detail ?? "Try again later."}
						</AlertDescription>
					</Alert>
				) : held === undefined || (!readOnly && loaded === undefined) ? (
					<Skeleton className="h-64 w-full" />
				) : (
					<SeriesEditContext value={editScope}>
						{!readOnly && (
							<CellProblems
								cells={problems}
								labels={labelList}
								elsewhere={elsewhere}
								onGoTo={({ component, index }) =>
									setGoTo({ rowId: String(index), colId: component })
								}
							/>
						)}
						<DataGrid
							key={`${project}/${network}/${type}/${attribute}`}
							columns={columns}
							rows={rows}
							rowId={rowId}
							focusCell={goTo}
							cellRange
							menuItems={menuItems}
							{...(!readOnly && {
								onPaste: write,
								onCellRangeClear: clear,
								onCellRangeFillDown: fillDown,
								onUndo: history.undo,
							})}
							actions={
								<>
									{field !== undefined && (
										<>
											{!readOnly && (
												<WideTemplateButton
													template={wideTemplate(type, field, names)}
													labels={networkRead.timesteps ?? []}
												/>
											)}
											<DownloadAllButton
												network={networkRead}
												type={type}
												field={field}
												components={names}
												version={version}
											/>
											{!readOnly && (
												<UploadAllButton
													network={networkRead}
													type={type}
													componentType={description.component_type}
													field={field}
													components={names}
												/>
											)}
										</>
									)}
								</>
							}
							filterPlaceholder="Filter timesteps…"
							summary={
								editedCount === 0
									? undefined
									: `${plural(editedCount, "cell")} edited`
							}
							empty={
								<p className="text-muted-foreground text-sm">
									{network} has no time axis.
								</p>
							}
						/>
					</SeriesEditContext>
				)}
			</PageBody>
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
