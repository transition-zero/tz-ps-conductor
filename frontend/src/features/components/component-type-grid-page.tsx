import {
	ChartLineIcon,
	CheckSquareIcon,
	CursorTextIcon,
	PlusIcon,
	SquareIcon,
	TrashIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import {
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSnapshotWeightingsQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { componentTypeQueryOptions } from "#/features/components/component-type";
import { loadDraft, useSeriesDraft } from "#/features/components/draft/store";
import { costCalculatorHelper } from "#/features/costs/cost-calculator-helper";
import { BulkCostCalculatorButton } from "#/features/costs/cost-calculator-panel";
import { NetworkButtons } from "#/features/networks/network-buttons";
import { ResultsOfRun } from "#/features/runs/results-of-run";
import { draftedSeries } from "#/features/series/series-draft";
import { SeriesSheet } from "#/features/series/series-sheet";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { useWindowDropHandler } from "#/features/shell/window-drop";
import {
	type CellRange,
	cellsOf,
	DataGrid,
	type DataGridMenuItem,
	type PastedCell,
} from "#/lib/data-grid";
import { plural } from "#/lib/format-number";
import { Button, buttonVariants } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import type { FileDrop } from "#/ui/hooks/use-file-drop";
import { AddComponentSheet, type SheetSource } from "./add/add-component-sheet";
import { bulkRows } from "./bulk-cost-rows";
import { DeleteComponentsDialog } from "./delete/delete-dialog";
import { useDeleteComponents } from "./delete/use-delete-components";
import { type DraftRow, overlayRows } from "./draft/draft";
import { useComponentsEditor } from "./editor-context";
import type { FieldHelper } from "./field-helper";
import { planCells, tickCells, toastSkipped } from "./grid/bulk-edit";
import {
	ColumnChooser,
	outputNames,
	requiredNames,
	useColumnChoice,
} from "./grid/column-chooser";
import {
	canAddSeries,
	componentColumns,
	DRAFT_ROW_CLASSES,
	exportedRow,
	fillToWidth,
	type GridContext,
} from "./grid/columns";
import { draftEdits } from "./grid/draft-edits";
import {
	defaultColumns,
	defaultOutputs,
	gridFields,
	inDeclaredOrder,
	isBool,
	isSeriesCapable,
	NO_SERIES,
	referenceTargets,
	zeroCostNotes,
} from "./grid/grid-fields";
import { GridScopeContext } from "./grid/grid-scope";
import { outputKeysOf, outputsBeside } from "./grid/output-values";
import { ResultsSwitch, useResultsShown } from "./grid/results-switch";
import { SetCellsDialog } from "./grid/set-cells-dialog";
import {
	defaultStatistics,
	useStatisticFields,
	useStatisticValues,
	withStatistics,
} from "./grid/statistic-columns";
import { ImportComponentsDialog } from "./import/import-dialog";
import { incomingFields } from "./incoming";
import { ResultsBanner } from "./results-banner";
import { componentRowsWithOutputsQueryOptions } from "./rows/component-rows";
import { singular, typeLabel, typeMaps } from "./type-label";
import { useDraft } from "./use-draft";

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
		await queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		);
		await Promise.all([
			queryClient.ensureQueryData(componentTypeQueryOptions(framework, type)),
			queryClient.ensureQueryData(
				componentRowsWithOutputsQueryOptions(project, network, type),
			),
			loadDraft(project, network),
		]);
	} catch (error) {
		throw notFoundFrom(error, { project, network, componentType: type });
	}
}

const NONE: string[] = [];
const HELPERS: readonly FieldHelper[] = [costCalculatorHelper];

const rowId = (row: DraftRow) => row.key;

function summaryOf(count: number, selected: number, seriesFailed: boolean) {
	return [
		plural(count, "component"),
		...(selected > 0 ? [`${selected} selected`] : []),
		...(seriesFailed ? ["Could not read the network's series."] : []),
	].join(" · ");
}

export function ComponentTypeGridPage({
	project,
	network,
	type,
	add = false,
}: {
	project: string;
	network: string;
	type: string;
	add?: boolean;
}) {
	const navigate = useNavigate();
	const { data: networkRead } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network),
	);
	const { framework, version_id: versionId } = networkRead;
	const base = versionId ?? "";
	const { data: description } = useSuspenseQuery(
		componentTypeQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const { data: saved } = useSuspenseQuery(
		componentRowsWithOutputsQueryOptions(project, network, type),
	);
	const draft = useDraft(project, network);
	const seriesDraft = useSeriesDraft(project, network)?.draft;
	const rows = useMemo(
		() => overlayRows(draft, type, description.component_type, saved.items),
		[draft, type, description, saved],
	);
	// Saved bodies too, so a column the draft clears stays until the draft is saved.
	const bodies = useMemo(
		() =>
			rows.flatMap((row) =>
				row.saved === undefined || row.saved === row.body
					? [row.body]
					: [row.saved, row.body],
			),
		[rows],
	);
	const count = rows.filter((row) => row.status !== "deleted").length;
	const seriesIndex = useQuery(
		getGetNetworkSeriesIndexQueryOptions(project, network),
	);
	const indexed = seriesIndex.data?.series[type] ?? NO_SERIES;
	const timesteps = networkRead.timesteps?.length ?? 0;
	const unsaved = useMemo(
		() => draftedSeries(seriesDraft, type, timesteps),
		[seriesDraft, type, timesteps],
	);
	const series = useMemo(() => {
		const merged: Record<string, Record<string, number>> = {};
		for (const attribute of new Set([
			...Object.keys(indexed),
			...Object.keys(unsaved),
		])) {
			merged[attribute] = { ...unsaved[attribute], ...indexed[attribute] };
		}
		return merged;
	}, [indexed, unsaved]);

	const solved = saved.outputs?.status === "succeeded";
	const drafted = useMemo(() => {
		const keys = new Set(
			rows.filter((row) => row.status !== undefined).map((row) => row.key),
		);
		for (const held of Object.values(unsaved)) {
			for (const key of Object.keys(held)) {
				keys.add(key);
			}
		}
		return keys;
	}, [rows, unsaved]);
	// A drafted row's outputs are for the inputs it no longer has.
	const outputs = useMemo(
		() => outputsBeside(saved.outputs, drafted),
		[saved.outputs, drafted],
	);
	const outputKeys = useMemo(
		() => outputKeysOf(saved.outputs),
		[saved.outputs],
	);
	const fields = useMemo(
		() => gridFields(description, bodies, { series }),
		[description, bodies, series],
	);
	const runId = solved ? (networkRead.results_run_id ?? undefined) : undefined;
	const statisticFields = useStatisticFields(
		framework,
		description.component_type,
		networkRead.derived_values,
	);
	const gridded = useMemo(
		() =>
			gridFields(description, bodies, {
				outputs: true,
				series,
				extraKeys: outputKeys,
			}),
		[description, bodies, series, outputKeys],
	);
	const allFields = useMemo(
		() => [...gridded, ...statisticFields],
		[gridded, statisticFields],
	);
	const shownSeries = useMemo(
		() => ({ ...outputs.series, ...series }),
		[outputs.series, series],
	);
	const listed = useMemo(
		() => [...inDeclaredOrder(description, gridded), ...statisticFields],
		[description, gridded, statisticFields],
	);
	const { names: typeNames, tokens } = useMemo(
		() => typeMaps(types.items),
		[types],
	);
	const pinned = useMemo(() => requiredNames(allFields), [allFields]);
	const outputFields = useMemo(() => outputNames(allFields), [allFields]);
	const [widthsReset, setWidthsReset] = useState(0);
	const [gridWidth, setGridWidth] = useState(0);
	const defaults = useMemo(
		() =>
			new Set([
				...fillToWidth(
					fields,
					defaultColumns(fields, bodies),
					gridWidth,
					{ series, tokens },
					true,
				),
				...defaultOutputs(allFields, bodies),
				...defaultStatistics(description.component_type),
			]),
		[fields, allFields, bodies, gridWidth, series, tokens, description],
	);
	const [chosen, choose] = useColumnChoice(
		framework,
		type,
		defaults,
		pinned,
		outputFields,
	);
	const [resultsShown, showResults] = useResultsShown(
		`${project}/${network}/${type}`,
		solved,
	);
	const visible = useMemo(
		() =>
			resultsShown
				? chosen
				: new Set([...chosen].filter((name) => !outputFields.has(name))),
		[chosen, resultsShown, outputFields],
	);
	const hasOutputs = outputFields.size > 0;
	const statisticValues = useStatisticValues({
		runId,
		versionId: networkRead.version_id ?? undefined,
		network: undefined,
		componentType: description.component_type,
		fields: statisticFields,
		shown: visible,
	});
	const shownOutputs = useMemo(
		() => withStatistics(outputs.values, drafted, statisticValues),
		[outputs.values, drafted, statisticValues],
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
	const [adding, setAdding] = useState(add);
	const [addSeen, setAddSeen] = useState(add);
	if (add !== addSeen) {
		setAddSeen(add);
		if (add) {
			setAdding(true);
		}
	}
	const [importing, setImporting] = useState<{
		dropped: FileDrop | undefined;
	}>();
	const [sourced, setSourced] =
		useState<Omit<SheetSource, "series" | "draftOnly">>();
	const [seriesOf, setSeriesOf] = useState<{ field: string; key: string }>();
	const openSeries = useCallback(
		(field: FieldDescription, row: DraftRow) =>
			setSeriesOf({ field: field.name, key: row.key }),
		[],
	);
	const seriesField = allFields.find((field) => field.name === seriesOf?.field);
	const seriesRow = rows.find((row) => row.key === seriesOf?.key);
	const [selection, setSelection] = useState({ type, ids: NONE });
	const selected = selection.type === type ? selection.ids : NONE;
	const select = useCallback(
		(ids: string[]) => setSelection({ type, ids }),
		[type],
	);
	const clearSelection = useCallback(() => select([]), [select]);
	const { clearRefusal, focus, undoable, undo } = useComponentsEditor();
	const focusCell = useMemo(
		() =>
			focus?.type === type
				? { rowId: focus.key, colId: focus.field }
				: undefined,
		[focus, type],
	);
	const incoming = useMemo(
		() => incomingFields(description, tokens),
		[description, tokens],
	);
	const deletes = useDeleteComponents({
		project,
		network,
		framework,
		versionId,
		type,
		typeNames,
		incoming,
		undoable,
		onDeleted: clearSelection,
	});
	const selectedRows = useMemo(() => {
		const ids = new Set(selected);
		return rows.filter((row) => ids.has(row.key) && row.status !== "deleted");
	}, [rows, selected]);

	const edits = useMemo(
		() =>
			draftEdits({
				project,
				network,
				base,
				type,
				incoming,
				clearRefusal,
				undoable,
			}),
		[project, network, base, type, incoming, clearRefusal, undoable],
	);
	// Read through a ref so a write from an open editor does not rebuild the columns.
	const latest = useRef({ rows, fields, series, edits });
	useLayoutEffect(() => {
		latest.current = { rows, fields, series, edits };
	});
	const writeCells = useCallback(
		(cells: readonly PastedCell[], checkboxesOnly = false) => {
			const { rows, fields, series, edits } = latest.current;
			const { writes, skipped } = planCells(
				cells,
				rows,
				fields,
				series,
				checkboxesOnly,
			);
			edits.editCells(writes);
			toastSkipped(skipped);
		},
		[],
	);
	const tickRange = useCallback(
		(range: CellRange, mode: boolean | "toggle") => {
			const { rows, fields, series } = latest.current;
			writeCells(tickCells(range, rows, fields, series, mode), true);
		},
		[writeCells],
	);
	const holdsCheckbox = (range: CellRange) =>
		fields.some((field) => isBool(field) && range.colIds.includes(field.name));
	const spaceOnRange = (range: CellRange) => {
		if (!holdsCheckbox(range)) {
			return false;
		}
		tickRange(range, "toggle");
		return true;
	};
	const [setting, setSetting] = useState<CellRange>();
	const menuItems = (range: CellRange): DataGridMenuItem[] => {
		const ids = new Set(range.rowIds);
		const deleting =
			selectedRows.length > 0
				? selectedRows
				: rows.filter((row) => ids.has(row.key) && row.status !== "deleted");
		const [rowId] = range.rowIds;
		const [colId] = range.colIds;
		const row =
			range.rowIds.length === 1
				? rows.find((one) => one.key === rowId)
				: undefined;
		const field =
			range.colIds.length === 1
				? fields.find((one) => one.name === colId)
				: undefined;
		const addSeries =
			row !== undefined &&
			field !== undefined &&
			canAddSeries(field, row, shownSeries)
				? [
						{
							label: "Add series",
							icon: <ChartLineIcon />,
							onSelect: () => openSeries(field, row),
						},
					]
				: [];
		const ticking = holdsCheckbox(range)
			? [
					{
						label: "Tick",
						icon: <CheckSquareIcon />,
						onSelect: () => tickRange(range, true),
					},
					{
						label: "Untick",
						icon: <SquareIcon />,
						onSelect: () => tickRange(range, false),
					},
				]
			: [];
		return [
			...addSeries,
			...ticking,
			{
				label: "Set selected cells…",
				icon: <CursorTextIcon />,
				onSelect: () => setSetting(range),
			},
			{
				label: `Delete ${plural(deleting.length, "component")}`,
				icon: <TrashIcon />,
				variant: "destructive",
				disabled: deleting.length === 0 || deletes.reading,
				onSelect: () => void deletes.start(deleting),
			},
		];
	};

	const seriesPageField =
		fields.find((field) => Object.keys(series[field.name] ?? {}).length > 0) ??
		fields.find(isSeriesCapable);

	const costField = fields.find((field) =>
		costCalculatorHelper.offers(field, type),
	);
	const weightings = useQuery({
		...getGetNetworkSnapshotWeightingsQueryOptions(project, network),
		enabled: costField !== undefined,
	});
	const weightingsCurrent =
		weightings.data !== undefined && weightings.data.version_id === versionId;
	const costLength = fields.find((field) => field.name === "length");
	const costMaxHours = fields.find((field) => field.name === "max_hours");
	const costRows = useMemo(
		() =>
			costField === undefined
				? []
				: bulkRows(selectedRows, costField, costLength, costMaxHours, series),
		[selectedRows, costField, costLength, costMaxHours, series],
	);

	const headerNotes = useMemo(
		() => zeroCostNotes(allFields, bodies, series),
		[allFields, bodies, series],
	);
	const gridContext = useMemo<GridContext>(
		() => ({
			project,
			network,
			framework,
			type,
			componentType: description.component_type,
			helpers: HELPERS,
			tokens,
			series: shownSeries,
			unsaved,
			outputs: shownOutputs,
			headerNotes,
			openSeries,
			...edits,
			writeCells,
			duplicate: (row) => setSourced({ mode: "duplicate", row }),
			editRow: (row) => setSourced({ mode: "edit", row }),
			remove: (row) => void deletes.start([row]),
		}),
		[
			project,
			network,
			framework,
			type,
			description,
			tokens,
			shownSeries,
			unsaved,
			shownOutputs,
			headerNotes,
			openSeries,
			edits,
			writeCells,
			deletes.start,
		],
	);
	const scope = useMemo(
		() => ({ fields: allFields, context: gridContext }),
		[allFields, gridContext],
	);
	const columns = useMemo(
		() => componentColumns(allFields, visible, gridContext),
		[allFields, visible, gridContext],
	);

	useWindowDropHandler({
		label: `Drop a .csv file to import ${typeLabel(type)}`,
		accept: [".csv"],
		onDrop: (dropped) => {
			if (seriesIndex.data === undefined) {
				toast.error(
					`Could not import ${dropped.files[0]?.name ?? "the drop"}.`,
					{
						description: "The network's series are not read yet. Try again.",
					},
				);
			} else {
				setImporting({ dropped });
			}
		},
	});

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{description.component_type}</PageHeaderTitle>
					{runId !== undefined && (
						<PageHeaderSubtitle>
							<ResultsOfRun runId={runId} />
						</PageHeaderSubtitle>
					)}
				</PageHeaderHeading>
				<PageHeaderActions>
					{seriesPageField !== undefined && (
						<Link
							to="/projects/$project/networks/$name/components/$type/series"
							params={{ project, name: network, type }}
							search={{ attribute: seriesPageField.name }}
							className={buttonVariants({ size: "sm" })}
						>
							<ChartLineIcon data-icon="inline-start" />
							Edit series
						</Link>
					)}
					<NetworkButtons network={networkRead} />
				</PageHeaderActions>
			</PageHeader>
			<ResultsBanner
				project={project}
				network={network}
				type={type}
				solved={solved}
			/>
			<GridScopeContext value={scope}>
				<DataGrid
					aria-label="Components"
					key={`${project}/${network}/${type}`}
					columns={columns}
					rows={rows}
					rowId={rowId}
					rowClasses={DRAFT_ROW_CLASSES}
					focusCell={focusCell}
					cellRange
					onCellRangeClear={(range) => writeCells(cellsOf(range, () => ""))}
					menuItems={menuItems}
					onUndo={undo}
					onCellRangeSpace={spaceOnRange}
					onPaste={writeCells}
					filterPlaceholder="Filter rows…"
					exportName={`${network}-${type}`}
					exportRow={exportedRow}
					onMeasured={setGridWidth}
					widthsReset={widthsReset}
					selection={{ selected, onChange: select }}
					summary={summaryOf(count, selected.length, seriesIndex.isError)}
					actions={
						<>
							{costField !== undefined && (
								<BulkCostCalculatorButton
									disabled={selectedRows.length === 0}
									framework={framework}
									type={type}
									field={costField}
									rows={costRows}
									{...(costLength === undefined
										? {}
										: { lengthLabel: costLength.display_name })}
									{...(costMaxHours === undefined
										? {}
										: { maxHoursLabel: costMaxHours.display_name })}
									timesteps={networkRead.timesteps ?? NONE}
									objective={
										weightingsCurrent
											? weightings.data?.weightings.objective
											: undefined
									}
									{...(weightingsCurrent
										? {}
										: {
												weightingsRead: weightings.isError
													? "failed"
													: "loading",
											})}
									onApply={(writes) => {
										const values = new Map(
											writes.map(({ key, value }) => [key, value]),
										);
										edits.editCells(
											selectedRows.flatMap((row) =>
												values.has(row.key)
													? [
															{
																row,
																field: costField.name,
																value: values.get(row.key),
															},
														]
													: [],
											),
										);
									}}
								/>
							)}
							{hasOutputs && (
								<ResultsSwitch shown={resultsShown} onChange={showResults} />
							)}
							<ColumnChooser
								fields={listed}
								visible={chosen}
								onChange={chooseColumns}
								onResetWidths={() => setWidthsReset((count) => count + 1)}
							/>
							<Button
								variant="outline"
								size="sm"
								disabled={seriesIndex.data === undefined}
								onClick={() => setImporting({ dropped: undefined })}
							>
								<UploadSimpleIcon data-icon="inline-start" />
								Import
							</Button>
						</>
					}
					end={
						<Button size="sm" onClick={() => setAdding(true)}>
							<PlusIcon data-icon="inline-start" />
							Add {singular(description.component_type)}
						</Button>
					}
				/>
			</GridScopeContext>
			<SeriesSheet
				network={networkRead}
				type={type}
				componentType={description.component_type}
				target={
					seriesField &&
					seriesRow && {
						field: seriesField,
						component: seriesRow.key,
						value: seriesRow.body[seriesField.name],
					}
				}
				held={
					seriesField &&
					seriesRow &&
					shownSeries[seriesField.name]?.[seriesRow.key]
				}
				draftOnly={
					seriesField &&
					seriesRow &&
					series[seriesField.name]?.[seriesRow.key] !== undefined &&
					indexed[seriesField.name]?.[seriesRow.key] === undefined
				}
				created={seriesRow?.status === "created"}
				onOpenChange={(open) => {
					if (!open) {
						setSeriesOf(undefined);
					}
				}}
			/>
			<SetCellsDialog
				open={setting !== undefined}
				onClose={() => setSetting(undefined)}
				onSet={(text) => {
					if (setting !== undefined) {
						writeCells(cellsOf(setting, () => text));
					}
				}}
			/>
			<DeleteComponentsDialog
				plan={deletes.plan}
				type={type}
				componentType={description.component_type}
				typeNames={typeNames}
				onConfirm={deletes.confirm}
				onCancel={deletes.cancel}
			/>
			<ImportComponentsDialog
				open={importing !== undefined}
				onOpenChange={(open) => {
					if (!open) {
						setImporting(undefined);
					}
				}}
				dropped={importing?.dropped}
				project={project}
				network={network}
				framework={framework}
				base={base}
				type={type}
				description={description}
				tokens={tokens}
				rows={rows}
				series={series}
			/>
			<AddComponentSheet
				open={adding || sourced !== undefined}
				onOpenChange={(open) => {
					setAdding(open);
					if (!open) {
						setSourced(undefined);
						if (add) {
							void navigate({
								to: "/projects/$project/networks/$name/components/$type",
								params: { project, name: network, type },
								search: ({ add: _, ...rest }) => rest,
								replace: true,
							});
						}
					}
				}}
				source={
					sourced && {
						...sourced,
						// With no index, a duplicate reads every field that takes a series
						// from the server, which answers 404 where it holds none.
						series: fields
							.filter((field) =>
								seriesIndex.isError && sourced.mode === "duplicate"
									? field.series_support !== "none"
									: series[field.name]?.[sourced.row.key] !== undefined,
							)
							.map((field) => field.name),
						// Unknown until the index is read.
						draftOnly: seriesIndex.isPending
							? undefined
							: fields
									.filter(
										(field) =>
											seriesIndex.isSuccess &&
											series[field.name]?.[sourced.row.key] !== undefined &&
											indexed[field.name]?.[sourced.row.key] === undefined,
									)
									.map((field) => field.name),
					}
				}
				incoming={incoming}
				helpers={HELPERS}
				scope={{ project, network, framework }}
				network={networkRead}
				baseVersion={base}
				type={type}
				componentType={description.component_type}
				fields={fields}
				portFamilies={description.port_families}
				shownColumns={visible}
				rows={rows}
				targetsOf={(field) => referenceTargets(field.references, tokens)}
			/>
		</PageBody>
	);
}
