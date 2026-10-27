import {
	CursorTextIcon,
	PlusIcon,
	TrashIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { costCalculatorHelper } from "#/features/costs/cost-calculator-helper";
import { BulkCostCalculatorButton } from "#/features/costs/cost-calculator-panel";
import { NetworkButtons } from "#/features/networks/network-buttons";
import { SeriesSheet } from "#/features/series/series-sheet";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { useWindowDropHandler } from "#/features/shell/window-drop";
import {
	type CellRange,
	DataGrid,
	type DataGridMenuItem,
	type PastedCell,
	pastedCells,
} from "#/lib/data-grid";
import { plural } from "#/lib/format-number";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import {
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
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
import { componentBody, type DraftRow, overlayRows } from "./draft/draft";
import { useComponentsEditor } from "./editor-context";
import type { FieldHelper } from "./field-helper";
import { inRange, planCells, rangeCells, toastSkipped } from "./grid/bulk-edit";
import { ColumnChooser, useColumnChoice } from "./grid/column-chooser";
import { columnarBodies } from "./grid/columnar-export";
import {
	componentColumns,
	DRAFT_ROW_CLASSES,
	exportedRow,
	fillToWidth,
	referenceTargets,
} from "./grid/columns";
import { draftEdits } from "./grid/draft-edits";
import { defaultColumns, gridFields, NO_SERIES } from "./grid/grid-fields";
import { SetCellsDialog } from "./grid/set-cells-dialog";
import { ImportComponentsDialog } from "./import/import-dialog";
import { incomingFields } from "./incoming";
import { componentRowsQueryOptions } from "./rows/component-rows";
import { singular, typeLabel, typeMaps } from "./type-label";
import { useDraft } from "./use-draft";

// `add` opens the Add sheet once the page shows, as a link from elsewhere asks.
export interface ComponentTypeSearch {
	add?: true;
}

export function readComponentTypeSearch(
	search: Record<string, unknown>,
): ComponentTypeSearch {
	return search.add === true || search.add === "true" ? { add: true } : {};
}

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
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, network, type),
			),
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
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const { data: saved } = useSuspenseQuery(
		componentRowsQueryOptions(project, network, type),
	);
	const draft = useDraft(project, network);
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
	const series = seriesIndex.data?.series[type] ?? NO_SERIES;

	const fields = useMemo(
		() => gridFields(description, bodies, { series }),
		[description, bodies, series],
	);
	const { names: typeNames, tokens } = useMemo(
		() => typeMaps(types.items),
		[types],
	);
	const [gridWidth, setGridWidth] = useState(0);
	const defaults = useMemo(
		() =>
			fillToWidth(
				fields,
				defaultColumns(fields, bodies),
				gridWidth,
				{ series, tokens },
				true,
			),
		[fields, bodies, gridWidth, series, tokens],
	);
	const [visible, choose] = useColumnChoice(framework, type, defaults);
	const [adding, setAdding] = useState(add);
	const [importing, setImporting] = useState<{
		dropped: FileDrop | undefined;
	}>();
	const [sourced, setSourced] = useState<Omit<SheetSource, "series">>();
	const [seriesOf, setSeriesOf] = useState<{ field: string; key: string }>();
	const openSeries = useCallback(
		(field: FieldDescription, row: DraftRow) =>
			setSeriesOf({ field: field.name, key: row.key }),
		[],
	);
	const seriesField = fields.find((field) => field.name === seriesOf?.field);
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
	const [shownRange, setShownRange] = useState<{
		type: string;
		range: CellRange | undefined;
	}>({ type, range: undefined });
	const range = shownRange.type === type ? shownRange.range : undefined;
	const changeRange = useCallback(
		(range: CellRange | undefined) => setShownRange({ type, range }),
		[type],
	);
	// Read through a ref so the editors' Ctrl/Cmd+Enter does not rebuild the columns
	// on every change of range.
	const latest = useRef({ rows, fields, series, range, edits });
	useLayoutEffect(() => {
		latest.current = { rows, fields, series, range, edits };
	});
	const writeCells = useCallback((cells: readonly PastedCell[]) => {
		const { rows, fields, series, edits } = latest.current;
		const { writes, skipped } = planCells(cells, rows, fields, series);
		edits.editCells(writes);
		toastSkipped(skipped);
	}, []);
	const setRange = useCallback(
		(row: DraftRow, field: string, text: string, value: unknown) => {
			const { range, edits } = latest.current;
			if (inRange(range, row.key, field)) {
				writeCells(rangeCells(range, text));
			} else {
				edits.edit(row, field, value);
			}
		},
		[writeCells],
	);
	const [setting, setSetting] = useState<CellRange>();
	const deleting = useMemo(() => {
		if (selectedRows.length > 0 || range === undefined) {
			return selectedRows;
		}
		const ids = new Set(range.rowIds);
		return rows.filter((row) => ids.has(row.key) && row.status !== "deleted");
	}, [rows, selectedRows, range]);
	const menuItems = useMemo(
		(): DataGridMenuItem[] => [
			{
				label: "Set selected cells…",
				icon: <CursorTextIcon />,
				onSelect: setSetting,
			},
			{
				label: `Delete ${plural(deleting.length, "component")}`,
				icon: <TrashIcon />,
				variant: "destructive",
				disabled: deleting.length === 0 || deletes.reading,
				onSelect: () => void deletes.start(deleting),
			},
		],
		[deleting, deletes.reading, deletes.start],
	);

	const costField = fields.find((field) =>
		costCalculatorHelper.offers(field, type),
	);
	const costLength = fields.find((field) => field.name === "length");
	const costRows = useMemo(
		() =>
			costField === undefined
				? []
				: bulkRows(selectedRows, costField, costLength, series),
		[selectedRows, costField, costLength, series],
	);

	const columns = useMemo(
		() =>
			componentColumns(fields, visible, {
				project,
				network,
				framework,
				type,
				componentType: description.component_type,
				helpers: HELPERS,
				tokens,
				series,
				openSeries,
				...edits,
				setRange,
				duplicate: (row) => setSourced({ mode: "duplicate", row }),
				editRow: (row) => setSourced({ mode: "edit", row }),
				remove: (row) => void deletes.start([row]),
			}),
		[
			fields,
			visible,
			project,
			network,
			framework,
			type,
			description,
			tokens,
			series,
			openSeries,
			edits,
			setRange,
			deletes.start,
		],
	);

	useWindowDropHandler({
		label: `Drop a .csv or .json file to import ${typeLabel(type)}`,
		accept: [".csv", ".json"],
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
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<Badge
							variant="outline"
							className="font-mono"
							render={
								<Link
									to="/frameworks/$framework/component-types/$type"
									params={{ framework, type }}
								/>
							}
						>
							{type}
						</Badge>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<NetworkButtons network={networkRead} />
				</PageHeaderActions>
			</PageHeader>
			<DataGrid
				key={`${project}/${network}/${type}`}
				columns={columns}
				rows={rows}
				rowId={rowId}
				rowClasses={DRAFT_ROW_CLASSES}
				focusCell={focusCell}
				cellRange
				onCellRangeChange={changeRange}
				onCellRangeClear={(range) => writeCells(rangeCells(range, ""))}
				menuItems={menuItems}
				onUndo={undo}
				onPaste={(text, target) => {
					const { cells, dropped } = pastedCells(text, target);
					writeCells(cells);
					if (dropped > 0) {
						toast(
							`${plural(dropped, "pasted cell")} past the grid's edge left out.`,
						);
					}
				}}
				filterPlaceholder="Filter rows…"
				exportName={`${network}-${type}`}
				exportJson={componentBody}
				exportColumnar={(shown) => columnarBodies(shown.map(componentBody))}
				exportRow={exportedRow}
				onMeasured={setGridWidth}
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
								timesteps={networkRead.timesteps ?? NONE}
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
						<ColumnChooser
							fields={fields}
							visible={visible}
							onChange={choose}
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
					seriesField && seriesRow && series[seriesField.name]?.[seriesRow.key]
				}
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
						writeCells(rangeCells(setting, text));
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
				timesteps={networkRead.timesteps?.length ?? 0}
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
								search: {},
								replace: true,
							});
						}
					}
				}}
				source={
					sourced && {
						...sourced,
						series: fields
							.filter(
								(field) => series[field.name]?.[sourced.row.key] !== undefined,
							)
							.map((field) => field.name),
					}
				}
				incoming={incoming}
				helpers={HELPERS}
				scope={{ project, network, framework }}
				baseVersion={base}
				type={type}
				componentType={description.component_type}
				fields={fields}
				shownColumns={visible}
				rows={rows}
				targetsOf={(field) => referenceTargets(field.references, tokens)}
			/>
		</PageBody>
	);
}
