import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "#/lib/data-grid";
import type { ComponentTypeSummary } from "#/sdk/generated/model/componentTypeSummary";
import {
	getGetFrameworkSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
export async function loadFrameworkPage(
	queryClient: QueryClient,
	framework: string,
): Promise<void> {
	try {
		await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkSuspenseQueryOptions(framework),
			),
			queryClient.ensureQueryData(
				getListFrameworkComponentTypesSuspenseQueryOptions(framework),
			),
		]);
	} catch (error) {
		throw notFoundFrom(error, { framework });
	}
}

export function FrameworkPage({ framework }: { framework: string }) {
	const { data: described } = useSuspenseQuery(
		getGetFrameworkSuspenseQueryOptions(framework),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);

	const columns = useMemo(() => columnsFor(framework), [framework]);

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{described.name}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex items-center gap-2">
						{described.version !== null && (
							<Badge variant="outline">{described.version}</Badge>
						)}
						<span>Component types</span>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
			</PageHeader>
			<DataGrid
				columns={columns}
				rows={types.items}
				rowId={typeId}
				filterPlaceholder="Filter component types…"
				exportFileName={`${framework}-component-types.csv`}
			/>
		</div>
	);
}

const typeId = (type: ComponentTypeSummary) => type.url_token;

function columnsFor(framework: string): DataGridColumn<ComponentTypeSummary>[] {
	return [
		{
			colId: "component_type",
			headerName: "Type",
			field: "component_type",
			cellRenderer: ({ data }: DataGridCellProps<ComponentTypeSummary>) =>
				data ? (
					<Link
						to="/frameworks/$framework/component-types/$type"
						params={{ framework, type: data.url_token }}
						className="font-medium hover:underline"
					>
						{data.component_type}
					</Link>
				) : null,
			cellClass: "py-2 leading-5!",
			width: 200,
		},
		{
			colId: "description",
			headerName: "Description",
			field: "description",
			wrapText: true,
			autoHeight: true,
			cellClass: "py-2 leading-5! text-muted-foreground",
			sortable: false,
			flex: 1,
		},
		{
			colId: "field_count",
			headerName: "Fields",
			field: "field_count",
			numeric: true,
			cellClass: "py-2 leading-5!",
			width: 110,
		},
	];
}
