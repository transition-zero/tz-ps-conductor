import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, notFound, redirect } from "@tanstack/react-router";
import { cn } from "cn";
import { useMemo } from "react";
import { isSeriesCapable } from "#/features/components/grid/grid-fields";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import { singular, typeLabel } from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { DataGrid, type DataGridColumn } from "#/lib/data-grid";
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
import {
	CELL_CLASSES,
	type Column,
	rowId,
	type TimestepRow,
	timestepRows,
	ValueCell,
} from "./series-cells";
import type { SeriesCells } from "./series-draft";
import { attributeSeriesQueryOptions, versionParams } from "./series-read";
import { ReadOnlyBadge, ShownVersion } from "./shown-version";
import { DownloadAllButton } from "./wide-series-actions";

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
		const [{ framework, timesteps = [] }] = await Promise.all([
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
		const [description] = await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, network, type, version),
			),
		]);
		const field = description.fields.find((item) => item.name === attribute);
		if (field !== undefined && isSeriesCapable(field)) {
			throw redirect({
				to: "/projects/$project/networks/$name/components/$type/series",
				params: { project, name: network, type },
				search: { attribute, ...(version === undefined ? {} : { version }) },
				replace: true,
			});
		}
		if (field === undefined || !isOutputSeries(field)) {
			throw notFound();
		}
		void queryClient.prefetchQuery(
			attributeSeriesQueryOptions(
				{ project, network, type, attribute, version },
				{ steps: timesteps.length },
				true,
			),
		);
	} catch (error) {
		throw notFoundFrom(error, { project, network });
	}
}

const isOutputSeries = (field: FieldDescription) =>
	field.is_output && field.series_support !== "none";

// An output's series for every component of the type, read-only: a solve's series are
// read from the whole results body, so paging them saves no read.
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
	const { framework } = networkRead;
	const { data: description } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: saved } = useSuspenseQuery(
		componentRowsQueryOptions(project, network, type, version),
	);
	const field = description.fields.find((item) => item.name === attribute);
	const series = useQuery(
		attributeSeriesQueryOptions(
			{ project, network, type, attribute, version },
			{ steps: (networkRead.timesteps ?? []).length },
			true,
		),
	);
	const held = series.data;
	const sources = useMemo<Column[]>(
		() =>
			saved.items.map((body) => ({
				component: body.name,
				held: held?.series[body.name],
				fallback: undefined,
			})),
		[saved, held],
	);
	const rows = useMemo(
		() => timestepRows(held?.timesteps ?? [], sources, NO_EDITS),
		[held, sources],
	);
	const names = useMemo(
		() => sources.map(({ component }) => component),
		[sources],
	);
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
					cellClass: (row) =>
						cn(row && CELL_CLASSES[row.cells[component]?.state ?? "empty"]),
				}),
			),
		],
		[sources, field],
	);
	const labels = held?.timesteps.length ?? networkRead.timesteps?.length ?? 0;

	return (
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
						<ReadOnlyBadge />
						{networkRead.version_id != null && (
							<ShownVersion
								project={project}
								network={network}
								versionId={networkRead.version_id}
							/>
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
			) : held === undefined ? (
				<Skeleton className="h-64 w-full" />
			) : (
				<DataGrid
					key={`${project}/${network}/${type}/${attribute}`}
					columns={columns}
					rows={rows}
					rowId={rowId}
					cellRange
					actions={
						field !== undefined && (
							<DownloadAllButton
								network={networkRead}
								type={type}
								field={field}
								components={names}
								version={version}
							/>
						)
					}
					filterPlaceholder="Filter timesteps…"
					empty={
						<p className="text-muted-foreground text-sm">
							{network} has no time axis.
						</p>
					}
				/>
			)}
		</PageBody>
	);
}

const NO_EDITS: Record<string, SeriesCells> = {};
