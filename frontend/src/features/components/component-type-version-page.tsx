import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import {
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useCallback, useMemo, useState } from "react";
import { track } from "#/features/product-tips/track";
import { versionParams } from "#/features/series/series-read";
import { SeriesSheet } from "#/features/series/series-sheet";
import { ReadOnlyBadge, ShownVersion } from "#/features/series/shown-version";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { DataGrid } from "#/lib/data-grid";
import { plural } from "#/lib/format-number";
import { buttonVariants } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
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
	defaultOutputs,
	gridFields,
	inDeclaredOrder,
	NO_SERIES,
	zeroCostNotes,
} from "./grid/grid-fields";
import { type GridScope, GridScopeContext } from "./grid/grid-scope";
import { outputKeysOf, outputsBeside } from "./grid/output-values";
import { ResultsSwitch, useResultsShown } from "./grid/results-switch";
import {
	defaultStatistics,
	useStatisticFields,
	useStatisticValues,
	withStatistics,
} from "./grid/statistic-columns";
import { componentRowsWithOutputsQueryOptions } from "./rows/component-rows";
import { typeLabel, typeMaps } from "./type-label";

const rowId = (row: DraftRow) => row.key;
const NO_SKIP: ReadonlySet<string> = new Set();

export async function loadComponentTypeVersionPage(
	queryClient: QueryClient,
	project: string,
	network: string,
	type: string,
	version: string,
): Promise<void> {
	try {
		const { framework } = await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, network, { version }),
		);
		void queryClient.prefetchQuery(
			getGetNetworkSeriesIndexQueryOptions(project, network, { version }),
		);
		await queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		);
		await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsWithOutputsQueryOptions(project, network, type, version),
			),
		]);
	} catch (error) {
		throw notFoundFrom(error, { project, network, componentType: type });
	}
}

export function ComponentTypeVersionPage({
	project,
	network,
	type,
	version,
}: {
	project: string;
	network: string;
	type: string;
	version: string;
}) {
	const { data: shown } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network, versionParams(version)),
	);
	const { framework } = shown;
	const { data: description } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const { data: saved } = useSuspenseQuery(
		componentRowsWithOutputsQueryOptions(project, network, type, version),
	);
	const seriesIndex = useQuery(
		getGetNetworkSeriesIndexQueryOptions(project, network, { version }),
	);
	const inputSeries = seriesIndex.data?.series[type] ?? NO_SERIES;
	const outputs = useMemo(
		() => outputsBeside(saved.outputs, NO_SKIP),
		[saved.outputs],
	);
	const series = useMemo(
		() => ({ ...outputs.series, ...inputSeries }),
		[outputs.series, inputSeries],
	);
	const rows = useMemo(
		() =>
			saved.items.map(
				(body): DraftRow => ({ key: body.name, body, changed: [] }),
			),
		[saved.items],
	);
	const bodies = saved.items;
	const solved = saved.outputs?.status === "succeeded";
	const runId = solved ? (shown.results_run_id ?? undefined) : undefined;
	const statisticFields = useStatisticFields(
		framework,
		description.component_type,
		shown.derived_values,
	);
	const gridded = useMemo(
		() =>
			gridFields(description, bodies, {
				outputs: true,
				series,
				extraKeys: outputKeysOf(saved.outputs),
			}),
		[description, bodies, series, saved.outputs],
	);
	const fields = useMemo(
		() => [...gridded, ...statisticFields],
		[gridded, statisticFields],
	);
	const listed = useMemo(
		() => [...inDeclaredOrder(description, gridded), ...statisticFields],
		[description, gridded, statisticFields],
	);
	const { tokens } = useMemo(() => typeMaps(types.items), [types]);
	const pinned = useMemo(() => requiredNames(fields), [fields]);
	const outputFields = useMemo(() => outputNames(fields), [fields]);
	const [widthsReset, setWidthsReset] = useState(0);
	const [gridWidth, setGridWidth] = useState(0);
	const defaults = useMemo(
		() =>
			new Set([
				...fillToWidth(
					fields,
					defaultColumns(fields, bodies, series),
					gridWidth,
					{ series, tokens },
					false,
				),
				...defaultOutputs(fields, bodies),
				...defaultStatistics(description.component_type),
			]),
		[fields, bodies, series, gridWidth, tokens, description],
	);
	const [chosen, choose] = useColumnChoice(
		framework,
		type,
		defaults,
		pinned,
		outputFields,
	);
	const [resultsShown, showResults] = useResultsShown(
		`${project}/${network}/${type}/${version}`,
		solved,
	);
	const visible = useMemo(
		() =>
			resultsShown
				? chosen
				: new Set([...chosen].filter((name) => !outputFields.has(name))),
		[chosen, resultsShown, outputFields],
	);
	const statisticValues = useStatisticValues({
		runId,
		versionId: shown.version_id ?? undefined,
		network: { project, name: network },
		componentType: description.component_type,
		fields: statisticFields,
		shown: visible,
	});
	const shownOutputs = useMemo(
		() => withStatistics(outputs.values, NO_SKIP, statisticValues),
		[outputs.values, statisticValues],
	);
	const chooseColumns = (next: ReadonlySet<string> | undefined) => {
		const ticked = next ?? defaults;
		if (
			[...ticked].some((name) => outputFields.has(name) && !chosen.has(name))
		) {
			showResults(true);
		}
		choose(next);
	};
	const [seriesOf, setSeriesOf] = useState<{ field: string; key: string }>();
	const openSeries = useCallback(
		(field: FieldDescription, row: DraftRow) =>
			setSeriesOf({ field: field.name, key: row.key }),
		[],
	);
	const seriesField = fields.find((field) => field.name === seriesOf?.field);
	const headerNotes = useMemo(
		() => zeroCostNotes(fields, bodies, series),
		[fields, bodies, series],
	);
	const scope = useMemo<GridScope>(
		() => ({
			fields,
			context: {
				project,
				network,
				type,
				tokens,
				series,
				openSeries,
				version,
				outputs: shownOutputs,
				headerNotes,
			},
		}),
		[
			fields,
			project,
			network,
			type,
			tokens,
			series,
			openSeries,
			version,
			shownOutputs,
			headerNotes,
		],
	);
	const columns = useMemo(
		() => componentColumns(fields, visible, scope.context),
		[fields, visible, scope],
	);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{description.component_type}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<ReadOnlyBadge />
						<ShownVersion
							project={project}
							network={network}
							versionId={version}
						/>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<Link
						to="/projects/$project/networks/$name/components/$type"
						params={{ project, name: network, type }}
						className={buttonVariants({ size: "sm" })}
					>
						Latest version
					</Link>
				</PageHeaderActions>
			</PageHeader>
			<GridScopeContext value={scope}>
				<DataGrid
					aria-label="Components"
					key={`${project}/${network}/${type}/${version}`}
					columns={columns}
					rows={rows}
					rowId={rowId}
					filterPlaceholder="Filter rows…"
					exportName={`${network}-${type}`}
					onExport={() => track("results_downloaded", { table: type })}
					onMeasured={setGridWidth}
					widthsReset={widthsReset}
					summary={plural(rows.length, "component")}
					actions={
						<>
							{outputFields.size > 0 && (
								<ResultsSwitch shown={resultsShown} onChange={showResults} />
							)}
							<ColumnChooser
								fields={listed}
								visible={chosen}
								onChange={chooseColumns}
								onResetWidths={() => setWidthsReset((count) => count + 1)}
							/>
						</>
					}
					empty={
						<p className="text-muted-foreground text-sm">
							No {typeLabel(type)} in this version.
						</p>
					}
				/>
			</GridScopeContext>
			<SeriesSheet
				network={shown}
				type={type}
				componentType={description.component_type}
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
		</PageBody>
	);
}
