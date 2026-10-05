import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { plural } from "#/features/projects/plural";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "#/lib/data-grid";
import type { Framework } from "#/sdk/generated/model/framework";
import { getListFrameworksSuspenseQueryOptions } from "#/sdk/generated/registry/registry";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";

function FrameworkNameCell({ data }: DataGridCellProps<Framework>) {
	if (data === undefined) {
		return null;
	}
	return (
		<Link
			to="/frameworks/$framework"
			params={{ framework: data.name }}
			className="font-medium hover:underline"
		>
			{data.name}
		</Link>
	);
}

const COLUMNS: DataGridColumn<Framework>[] = [
	{
		colId: "name",
		headerName: "Name",
		field: "name",
		cellRenderer: FrameworkNameCell,
		flex: 1,
	},
	{
		colId: "version",
		headerName: "Version",
		field: "version",
		valueFormatter: ({ value }) => value ?? "—",
		cellClass: "font-mono",
		width: 160,
	},
	{
		colId: "component_types",
		headerName: "Component types",
		field: "component_type_count",
		numeric: true,
		width: 180,
	},
];

const frameworkId = (framework: Framework) => framework.name;

export function FrameworksHome() {
	const { data } = useSuspenseQuery(getListFrameworksSuspenseQueryOptions());

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Frameworks</PageHeaderTitle>
					<PageHeaderSubtitle>
						{plural(data.items.length, "framework")} installed
					</PageHeaderSubtitle>
				</PageHeaderHeading>
			</PageHeader>
			<DataGrid
				columns={COLUMNS}
				rows={data.items}
				rowId={frameworkId}
				filterPlaceholder="Filter…"
				empty={
					<p className="text-muted-foreground text-sm">
						No frameworks installed.
					</p>
				}
			/>
		</div>
	);
}
