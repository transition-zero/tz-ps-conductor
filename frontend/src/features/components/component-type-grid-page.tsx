import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { useMemo } from "react";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { DataGrid } from "#/lib/data-grid";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import {
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { ColumnChooser, useColumnChoice } from "./grid/column-chooser";
import { componentColumns } from "./grid/columns";
import {
	defaultColumns,
	gridFields,
	type TypeSeries,
} from "./grid/grid-fields";
import {
	componentRowsQueryOptions,
	useComponentRows,
} from "./rows/component-rows";

export async function loadComponentTypeGridPage(
	queryClient: QueryClient,
	project: string,
	network: string,
	type: string,
): Promise<void> {
	try {
		const { framework } = await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, network),
		);
		void queryClient.prefetchQuery(
			getGetNetworkSeriesIndexQueryOptions(project, network),
		);
		const types = await queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		);
		if (!types.items.some((item) => item.url_token === type)) {
			throw notFound();
		}
		await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, network, type),
			),
		]);
	} catch (error) {
		throw notFoundFrom(error, { project, network });
	}
}

const NO_SERIES: TypeSeries = {};

const rowId = (row: ComponentBody) => row.name;

export function ComponentTypeGridPage({
	project,
	network,
	type,
}: {
	project: string;
	network: string;
	type: string;
}) {
	const {
		data: { framework },
	} = useSuspenseQuery(getGetNetworkSuspenseQueryOptions(project, network));
	const { data: description } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const rows = useComponentRows(project, network, type);
	const seriesIndex = useQuery(
		getGetNetworkSeriesIndexQueryOptions(project, network),
	);
	const series = seriesIndex.data?.series[type] ?? NO_SERIES;

	const fields = useMemo(
		() => gridFields(description, rows),
		[description, rows],
	);
	const defaults = useMemo(
		() => defaultColumns(fields, rows, series),
		[fields, rows, series],
	);
	const [visible, choose] = useColumnChoice(framework, type, defaults);
	const tokens = useMemo(
		() =>
			new Map(types.items.map((item) => [item.component_type, item.url_token])),
		[types],
	);
	const columns = useMemo(
		() =>
			componentColumns(fields, visible, { project, network, tokens, series }),
		[fields, visible, project, network, tokens, series],
	);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle className="flex items-baseline gap-2">
						{description.component_type}
						<span className="font-normal text-base text-muted-foreground tabular-nums">
							{rows.length}
						</span>
					</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name: network }}
							className="text-primary hover:underline dark:text-foreground"
						>
							{network}
						</Link>
						<Badge variant="outline" className="font-mono">
							{type}
						</Badge>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
			</PageHeader>
			<DataGrid
				columns={columns}
				rows={rows}
				rowId={rowId}
				filterPlaceholder="Filter rows…"
				exportFileName={`${network}-${type}.csv`}
				summary={
					seriesIndex.isError
						? "Could not read the network's series."
						: undefined
				}
				actions={
					<ColumnChooser fields={fields} visible={visible} onChange={choose} />
				}
				empty={
					<p className="text-muted-foreground text-sm">
						No {type.replaceAll("_", " ")} yet.
					</p>
				}
			/>
		</PageBody>
	);
}
