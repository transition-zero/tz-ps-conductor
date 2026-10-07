import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { DataGrid, type DataGridColumn } from "#/lib/data-grid";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import { getGetNetworkSuspenseQueryOptions } from "#/sdk/generated/networks/networks";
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

const COLUMNS: DataGridColumn<ComponentBody>[] = [
	{
		colId: "name",
		field: "name",
		headerName: "Name",
		filter: "text",
		cellClass: "font-medium",
		flex: 1,
	},
];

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
	const rows = useComponentRows(project, network, type);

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
				columns={COLUMNS}
				rows={rows}
				rowId={rowId}
				filterPlaceholder="Filter rows…"
				exportFileName={`${network}-${type}.csv`}
				empty={
					<p className="text-muted-foreground text-sm">
						No {type.replaceAll("_", " ")} yet.
					</p>
				}
			/>
		</PageBody>
	);
}
