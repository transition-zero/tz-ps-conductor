import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { DataGrid } from "#/lib/data-grid";
import { getGetNetworkSeriesIndexQueryOptions } from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Skeleton } from "#/ui/components/skeleton";
import type { DraftRow } from "./draft/draft";
import { ColumnChooser, useColumnChoice } from "./grid/column-chooser";
import { componentColumns } from "./grid/columns";
import {
	defaultColumns,
	gridFields,
	type TypeSeries,
} from "./grid/grid-fields";
import { componentRowsQueryOptions } from "./rows/component-rows";

const NO_SERIES: TypeSeries = {};

const rowId = (row: DraftRow) => row.key;

// A type's components as one saved version holds them, outputs included, with no
// editing.
export function ComponentVersionGrid({
	project,
	network,
	framework,
	version,
	type,
	summary,
}: {
	project: string;
	network: string;
	framework: string;
	version: string;
	type: string;
	summary?: string;
}) {
	const description = useQuery(
		getGetFrameworkComponentTypeQueryOptions(framework, type),
	);
	const types = useQuery(getListFrameworkComponentTypesQueryOptions(framework));
	const components = useQuery(
		componentRowsQueryOptions(project, network, type, version),
	);
	const seriesIndex = useQuery(
		getGetNetworkSeriesIndexQueryOptions(project, network, { version }),
	);
	const series = seriesIndex.data?.series[type] ?? NO_SERIES;

	const rows = useMemo(
		() =>
			(components.data?.items ?? []).map(
				(body): DraftRow => ({ key: body.name, body, changed: [] }),
			),
		[components.data],
	);
	const bodies = useMemo(() => rows.map((row) => row.body), [rows]);
	const fields = useMemo(
		() =>
			description.data === undefined
				? []
				: gridFields(description.data, bodies, { outputs: true }),
		[description.data, bodies],
	);
	const defaults = useMemo(
		() => defaultColumns(fields, bodies, series),
		[fields, bodies, series],
	);
	const [visible, choose] = useColumnChoice(
		framework,
		type,
		defaults,
		"solved",
	);
	const tokens = useMemo(
		() =>
			new Map(
				(types.data?.items ?? []).map((item) => [
					item.component_type,
					item.url_token,
				]),
			),
		[types.data],
	);
	const columns = useMemo(
		() =>
			componentColumns(fields, visible, {
				project,
				network,
				type,
				tokens,
				series,
			}),
		[fields, visible, project, network, type, tokens, series],
	);

	if (description.isError || components.isError) {
		return (
			<p className="p-4 text-muted-foreground text-sm">
				Could not read these components.
			</p>
		);
	}
	if (description.isPending || components.isPending) {
		return <Skeleton className="m-4 h-40" />;
	}
	return (
		<DataGrid
			columns={columns}
			rows={rows}
			rowId={rowId}
			filterPlaceholder="Filter rows…"
			exportFileName={`${network}-${type}.csv`}
			summary={summary}
			actions={
				<ColumnChooser fields={fields} visible={visible} onChange={choose} />
			}
			empty={
				<p className="text-muted-foreground text-sm">
					No {type.replaceAll("_", " ")} in this version.
				</p>
			}
		/>
	);
}
