import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Framework } from "@tz-ps-composer/sdk/generated/model/framework";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import { getListFrameworksQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { useMemo } from "react";
import { VersionName } from "#/features/versions/version-name";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "#/lib/data-grid";
import { formatDate } from "#/lib/format-date";
import { plural } from "#/lib/format-number";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";
import { frameworkName } from "./framework-name";
import { NetworkActions } from "./network-actions";
import { NetworkStatus, statusLabel } from "./network-status";
import { NewNetworkButton } from "./new-network-dialog";

function NameCell({ data }: DataGridCellProps<Network>) {
	return data ? (
		<Link
			to="/projects/$project/networks/$name"
			params={{ project: data.project, name: data.name }}
			className="font-medium hover:underline"
		>
			{data.name}
		</Link>
	) : null;
}

function ActionsCell({ data }: DataGridCellProps<Network>) {
	return data ? (
		<NetworkActions
			project={data.project}
			name={data.name}
			trigger={
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={`${data.name} actions`}
				/>
			}
		/>
	) : null;
}

const columnsFor = (
	frameworks: readonly Framework[] | undefined,
): DataGridColumn<Network>[] => [
	{
		colId: "name",
		headerName: "Name",
		field: "name",
		cellRenderer: NameCell,
		filter: "text",
		flex: 1,
	},
	{
		colId: "framework",
		headerName: "Framework",
		valueGetter: ({ data }) =>
			data ? frameworkName(frameworks, data.framework) : undefined,
		cellRenderer: ({ data }: DataGridCellProps<Network>) =>
			data ? (
				<Badge variant="outline">
					{frameworkName(frameworks, data.framework)}
				</Badge>
			) : null,
		filter: "set",
		width: 130,
	},
	{
		colId: "version",
		headerName: "Version",
		cellRenderer: ({ data }: DataGridCellProps<Network>) =>
			data ? <VersionName network={data} link="versions" /> : null,
		sortable: false,
		flex: 1,
	},
	{
		colId: "status",
		headerName: "Status",
		valueGetter: ({ data }) => statusLabel(data?.status),
		cellRenderer: ({ data }: DataGridCellProps<Network>) =>
			data ? <NetworkStatus status={data.status} /> : null,
		filter: "set",
		width: 150,
	},
	{
		colId: "created",
		headerName: "Created",
		field: "created_at",
		valueFormatter: ({ value }) => formatDate(value),
		cellClass: "text-muted-foreground",
		numeric: true,
		width: 140,
	},
	{
		colId: "actions",
		headerName: "",
		cellRenderer: ActionsCell,
		sortable: false,
		filter: false,
		width: 100,
	},
];

const networkId = (network: Network) => network.name;

export function NetworksGrid({
	project,
	networks,
}: {
	project: string;
	networks: Network[];
}) {
	const navigate = useNavigate();
	const installed = useQuery(getListFrameworksQueryOptions());
	const columns = useMemo(
		() => columnsFor(installed.data?.items),
		[installed.data],
	);
	return (
		<DataGrid
			aria-label="Networks"
			columns={columns}
			rows={networks}
			rowId={networkId}
			filterPlaceholder="Filter…"
			summary={plural(networks.length, "network")}
			onRowOpen={(network) =>
				navigate({
					to: "/projects/$project/networks/$name",
					params: { project: network.project, name: network.name },
				})
			}
			empty={
				<Empty>
					<EmptyHeader>
						<EmptyTitle>No networks yet</EmptyTitle>
						<EmptyDescription>
							A network is the power system you build, run and compare.
						</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<NewNetworkButton project={project} />
					</EmptyContent>
				</Empty>
			}
		/>
	);
}
