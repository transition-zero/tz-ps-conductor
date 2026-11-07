import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { SeriesSheet } from "#/features/series/series-sheet";
import { DataGrid } from "#/lib/data-grid";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { NetworkResults } from "#/sdk/generated/model/networkResults";
import {
	getGetNetworkOutputSeriesIndexQueryOptions,
	getGetNetworkQueryOptions,
	getGetNetworkResultsQueryOptions,
	getGetNetworkSeriesIndexQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Skeleton } from "#/ui/components/skeleton";
import type { DraftRow } from "./draft/draft";
import {
	ColumnChooser,
	outputNames,
	requiredNames,
	useColumnChoice,
} from "./grid/column-chooser";
import { componentColumns, fillToWidth } from "./grid/columns";
import {
	defaultColumns,
	gridFields,
	inDeclaredOrder,
	NO_SERIES,
	type TypeSeries,
} from "./grid/grid-fields";
import { type GridScope, GridScopeContext } from "./grid/grid-scope";
import { componentRowsQueryOptions } from "./rows/component-rows";
import { typeLabel, typeMaps } from "./type-label";

const rowId = (row: DraftRow) => row.key;

type TypeOutputs = Readonly<
	Record<string, Readonly<Record<string, number | readonly number[]>>>
>;

// A version's output constants, and each output series of one value, are in its results,
// not its component bodies. Its longer output series are counted by the output index and
// read when one is opened.
function withOutputs(body: ComponentBody, outputs: TypeOutputs): ComponentBody {
	const values = Object.entries(outputs).flatMap(([field, byName]) => {
		const value = byName[body.name];
		if (typeof value === "number") {
			return [[field, value] as const];
		}
		return value?.length === 1 ? [[field, value[0]] as const] : [];
	});
	return values.length === 0
		? body
		: { ...body, ...Object.fromEntries(values) };
}

function longerThanOne(held: TypeSeries): TypeSeries {
	return Object.fromEntries(
		Object.entries(held).flatMap(([field, byName]) => {
			const longer = Object.entries(byName).filter(([, length]) => length > 1);
			return longer.length === 0 ? [] : [[field, Object.fromEntries(longer)]];
		}),
	);
}

function typeOutputs(
	results: NetworkResults | undefined,
	type: string,
): TypeOutputs {
	return results?.outputs[type] ?? {};
}

// A type's components as one saved version holds them, outputs included, with no
// editing.
export function ComponentVersionGrid({
	project,
	network,
	framework,
	version,
	type,
	summary,
	onExport,
}: {
	project: string;
	network: string;
	framework: string;
	version: string;
	type: string;
	summary?: string;
	onExport?: (format: "csv") => void;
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
	const outputIndex = useQuery(
		getGetNetworkOutputSeriesIndexQueryOptions(project, network, { version }),
	);
	const results = useQuery(
		getGetNetworkResultsQueryOptions(project, network, {
			version,
			series: false,
		}),
	);
	const outputs = useMemo(
		() => typeOutputs(results.data, type),
		[results.data, type],
	);
	const inputSeries = seriesIndex.data?.series[type] ?? NO_SERIES;
	const outputSeries = useMemo(
		() => longerThanOne(outputIndex.data?.series[type] ?? NO_SERIES),
		[outputIndex.data, type],
	);
	const series = useMemo(
		() => ({ ...inputSeries, ...outputSeries }),
		[inputSeries, outputSeries],
	);

	const rows = useMemo(
		() =>
			(components.data?.items ?? []).map(
				(body): DraftRow => ({
					key: body.name,
					body: withOutputs(body, outputs),
					changed: [],
				}),
			),
		[components.data, outputs],
	);
	const bodies = useMemo(() => rows.map((row) => row.body), [rows]);
	const fields = useMemo(
		() =>
			description.data === undefined
				? []
				: gridFields(description.data, bodies, { outputs: true, series }),
		[description.data, bodies, series],
	);
	const listed = useMemo(
		() =>
			description.data === undefined
				? []
				: inDeclaredOrder(description.data, fields),
		[description.data, fields],
	);
	const { tokens } = useMemo(
		() => typeMaps(types.data?.items ?? []),
		[types.data],
	);
	const pinned = useMemo(() => requiredNames(fields), [fields]);
	const outputFields = useMemo(() => outputNames(fields), [fields]);
	const [widthsReset, setWidthsReset] = useState(0);
	const [gridWidth, setGridWidth] = useState(0);
	const defaults = useMemo(
		() =>
			fillToWidth(
				fields,
				defaultColumns(fields, bodies, series),
				gridWidth,
				{ series, tokens },
				false,
			),
		[fields, bodies, series, gridWidth, tokens],
	);
	const [visible, choose] = useColumnChoice(
		framework,
		type,
		defaults,
		pinned,
		outputFields,
	);
	const networkRead = useQuery(
		getGetNetworkQueryOptions(project, network, { version }),
	);
	const [seriesOf, setSeriesOf] = useState<{ field: string; key: string }>();
	const openSeries = useCallback(
		(field: FieldDescription, row: DraftRow) =>
			setSeriesOf({ field: field.name, key: row.key }),
		[],
	);
	const seriesField = fields.find((field) => field.name === seriesOf?.field);
	const scope = useMemo<GridScope>(
		() => ({
			fields,
			context: { project, network, type, tokens, series, openSeries, version },
		}),
		[fields, project, network, type, tokens, series, openSeries, version],
	);
	const columns = useMemo(
		() => componentColumns(fields, visible, scope.context),
		[fields, visible, scope],
	);

	if (description.isError || components.isError) {
		return (
			<p className="p-4 text-muted-foreground text-sm">
				Could not read these components.
			</p>
		);
	}
	if (
		description.isPending ||
		components.isPending ||
		results.isPending ||
		outputIndex.isPending
	) {
		return <Skeleton className="m-4 h-40" />;
	}
	return (
		<GridScopeContext value={scope}>
			<DataGrid
				columns={columns}
				rows={rows}
				rowId={rowId}
				filterPlaceholder="Filter rows…"
				exportName={`${network}-${type}`}
				onExport={onExport}
				onMeasured={setGridWidth}
				widthsReset={widthsReset}
				summary={summary}
				actions={
					<ColumnChooser
						fields={listed}
						visible={visible}
						onChange={choose}
						onResetWidths={() => setWidthsReset((count) => count + 1)}
					/>
				}
				empty={
					<p className="text-muted-foreground text-sm">
						No {typeLabel(type)} in this version.
					</p>
				}
			/>
			{networkRead.data !== undefined && description.data !== undefined && (
				<SeriesSheet
					network={networkRead.data}
					type={type}
					componentType={description.data.component_type}
					target={
						seriesField &&
						seriesOf && {
							field: seriesField,
							component: seriesOf.key,
							value: rows.find((row) => row.key === seriesOf.key)?.body[
								seriesField.name
							],
						}
					}
					held={
						seriesField && seriesOf && series[seriesField.name]?.[seriesOf.key]
					}
					onOpenChange={(open) => {
						if (!open) {
							setSeriesOf(undefined);
						}
					}}
				/>
			)}
		</GridScopeContext>
	);
}
