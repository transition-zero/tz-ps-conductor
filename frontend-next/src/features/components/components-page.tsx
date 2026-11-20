import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type CSSProperties, useId, useMemo } from "react";
import { DataGrid, type DataGridColumn } from "@/components/data-grid";
import { TypeList } from "@/features/components/type-list";
import { useTypeListHidden } from "@/features/components/use-type-list-hidden";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { ReadFailed } from "@/features/networks/read-failed";
import { typeLabel } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { PanelLeftCloseIcon, PanelLeftIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

export function componentRowsQueryOptions(
	project: string,
	name: string,
	type: string,
	version?: string,
) {
	return getListComponentsQueryOptions(
		project,
		name,
		type,
		version === undefined ? undefined : { version },
	);
}

export function componentTypeQueryOptions(framework: string, type: string) {
	return getGetFrameworkComponentTypeQueryOptions(framework, type, {
		descriptions: true,
	});
}

export function ComponentsPage({
	project,
	name,
	version,
	type,
}: {
	project: string;
	name: string;
	version?: string;
	type: string;
}) {
	const { t, i18n } = useLingui();
	const title = useId();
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
	const counts = network.data?.component_counts ?? {};
	const summary = types.data?.items.find((each) => each.url_token === type);
	const label = typeLabel(type);
	const failed =
		(rows.data === undefined && rows.isError) ||
		(description.data === undefined && description.isError);
	const listHidden = useTypeListHidden((state) => state.hidden);
	const toggleList = useTypeListHidden((state) => state.toggle);
	const columns = useMemo(
		() => gridColumns(description.data?.fields ?? []),
		[description.data],
	);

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
					counts={counts}
				/>
			)}
			<div
				className={cn(
					"flex h-(--components-height) min-h-0 min-w-0 shrink-0 flex-col px-4 pb-4 lg:h-auto lg:flex-1 lg:pe-0",
					listHidden ? "lg:ps-4" : "lg:ps-0",
				)}
			>
				<Card
					aria-labelledby={title}
					aria-busy={!failed && (rows.isPending || description.isPending)}
					className="min-h-0 flex-1"
				>
					<div className="flex h-12 shrink-0 items-center gap-3 border-b px-3">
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
						<div className="flex min-w-0 items-center gap-2">
							{summary && <ComponentGlyph glyph={summary.display.glyph} />}
							<h1 id={title} className="truncate text-sm font-semibold">
								{label}
							</h1>
							<span className="text-xs text-muted-foreground tabular-nums">
								{i18n.number(counts[type] ?? 0)}
							</span>
						</div>
					</div>
					{failed ? (
						<ReadFailed
							title={t`${label} could not be read`}
							error={
								rows.data === undefined && rows.isError
									? rows.error
									: description.error
							}
							onRetry={() => {
								if (rows.isError) void rows.refetch();
								if (description.isError) void description.refetch();
							}}
							className="items-center p-10 text-center"
						/>
					) : rows.data === undefined || description.data === undefined ? (
						<SkeletonRows />
					) : (
						<DataGrid<ComponentBody>
							aria-label={label}
							columns={columns}
							rows={rows.data.items}
							rowId={rowId}
							framed={false}
						/>
					)}
				</Card>
			</div>
		</div>
	);
}

const rowId = (row: ComponentBody) => row.name;

function gridColumns(
	fields: readonly {
		name: string;
		default_rank: number | null;
		is_output: boolean;
	}[],
): DataGridColumn<ComponentBody>[] {
	return [
		{ colId: "name", headerName: "name", field: "name", pinned: "left" },
		...fields
			.filter((field) => field.default_rank !== null && !field.is_output)
			.sort((a, b) => (a.default_rank ?? 0) - (b.default_rank ?? 0))
			.map(
				(field): DataGridColumn<ComponentBody> => ({
					colId: field.name,
					headerName: field.name,
					valueGetter: ({ data }) => data?.[field.name],
				}),
			),
	];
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
