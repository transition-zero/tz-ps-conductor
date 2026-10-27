import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "#/lib/data-grid";
import { plural } from "#/lib/format-number";
import type { Framework } from "#/sdk/generated/model/framework";
import { getListFrameworksSuspenseQueryOptions } from "#/sdk/generated/registry/registry";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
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
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Frameworks</PageHeaderTitle>
				</PageHeaderHeading>
			</PageHeader>
			<DataGrid
				columns={COLUMNS}
				rows={data.items}
				rowId={frameworkId}
				filterPlaceholder="Filter…"
				summary={`${plural(data.items.length, "framework")} installed`}
				empty={
					<p className="text-muted-foreground text-sm">
						No frameworks installed.
					</p>
				}
			/>
		</PageBody>
	);
}
