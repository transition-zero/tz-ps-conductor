import {
	ArrowCounterClockwiseIcon,
	CaretDownIcon,
	ChartLineIcon,
	CopyIcon,
	PencilSimpleIcon,
	PlusIcon,
	TrashIcon,
} from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { FieldReference } from "@tz-ps-conductor/sdk/generated/model/fieldReference";
import { cn } from "cn";
import type { ReactNode } from "react";
import { HelpPopover } from "#/features/forms/help";
import {
	type DataGridCellProps,
	type DataGridColumn,
	startEditing,
} from "#/lib/data-grid";
import { displayUnit, inDegrees, toDegrees } from "#/lib/display-unit";
import { plural } from "#/lib/format-number";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { BoolToggle } from "../bool-toggle";
import type { DraftRow } from "../draft/draft";
import { refusalAt, useComponentsEditor } from "../editor-context";
import { displayValue } from "../format-value";
import {
	type EditContext,
	NameEditor,
	ReferenceEditor,
	ValueEditor,
} from "./editors";
import {
	asBool,
	isBool,
	isNumeric,
	isSeriesCapable,
	isSet,
	referenceTargets,
	type TypeSeries,
} from "./grid-fields";
import { isEditing, useGridScope } from "./grid-scope";
import { isStatisticName } from "./statistic-columns";

// What a read-only grid needs: links and series chips, no editing. With `openSeries`
// a chip opens its series, and in an editing grid a row's empty series-capable cell
// offers one, disabled until the component is saved.
export interface ViewContext {
	project: string;
	network: string;
	type: string;
	// component_type -> url token
	tokens: ReadonlyMap<string, string>;
	series: TypeSeries;
	// The series the draft holds, which `series` already includes.
	unsaved?: TypeSeries;
	openSeries?: (field: FieldDescription, row: DraftRow) => void;
	// The version a read-only grid shows, where its series counts open the set view.
	version?: string;
	// Output constants by component name, then attribute, for a grid whose rows hold
	// inputs only. Where it is given, an output field reads from it and no row holds one.
	outputs?: Readonly<Record<string, Readonly<Record<string, number>>>>;
	// Field name -> a note for its column header's tooltip.
	headerNotes?: Readonly<Record<string, string>>;
}

export interface GridContext extends ViewContext, EditContext {
	revert: (row: DraftRow, field: string) => void;
	remove: (row: DraftRow) => void;
	restore: (row: DraftRow) => void;
	reset: (row: DraftRow) => void;
	duplicate: (row: DraftRow) => void;
	editRow: (row: DraftRow) => void;
}

const CHANGED = "bg-warning-accent/25";

function isChanged(
	row: DraftRow,
	field: FieldDescription,
	context: Pick<ViewContext, "unsaved">,
): boolean {
	return (
		row.changed.includes(field.name) ||
		context.unsaved?.[field.name]?.[row.key] !== undefined
	);
}

const OUTPUT = "bg-primary/5";

// AG Grid's theme styles rows outside Tailwind's layers, so a row's look is set on
// its cells, and with `!` where the theme sets the same property.
export const DRAFT_ROW_CLASSES = {
	"[&_.ag-cell]:bg-success/10": (row: DraftRow) => row.status === "created",
	"[&_.ag-cell]:bg-destructive/10 [&_.ag-cell]:text-muted-foreground! [&_.ag-cell]:line-through":
		(row: DraftRow) => row.status === "deleted",
};

function bodyOf(
	field: FieldDescription,
	row: DraftRow,
	context: Pick<ViewContext, "outputs">,
): ComponentBody {
	return field.is_output && context.outputs !== undefined
		? { ...row.body, ...context.outputs[row.key] }
		: row.body;
}

function sortValue(
	field: FieldDescription,
	draftRow: DraftRow | undefined,
	context: Pick<ViewContext, "outputs">,
) {
	if (draftRow === undefined) {
		return null;
	}
	const row = bodyOf(field, draftRow, context);
	const value = isSet(row, field.name)
		? row[field.name]
		: field.is_output
			? null
			: field.default;
	if (value === null || value === undefined) {
		return null;
	}
	if (isNumeric(field)) {
		return typeof value === "number" || typeof value === "string"
			? Number(value)
			: null;
	}
	return typeof value === "object" ? displayValue(value) : String(value);
}

function timestepsOf(
	field: FieldDescription,
	key: string | undefined,
	series: TypeSeries,
): number | undefined {
	return key === undefined ? undefined : series[field.name]?.[key];
}

export function canAddSeries(
	field: FieldDescription,
	row: DraftRow,
	series: TypeSeries,
): boolean {
	return (
		isSeriesCapable(field) &&
		row.status !== "deleted" &&
		timestepsOf(field, row.key, series) === undefined
	);
}

const seriesChip = (timesteps: number) => `series · ${displayValue(timesteps)}`;

const shownChip = (timesteps: number) => {
	const label = seriesChip(timesteps);
	return label.charAt(0).toUpperCase() + label.slice(1);
};

function SeriesCount({
	field,
	held,
	context,
}: {
	field: FieldDescription;
	held: number;
	context: ViewContext | GridContext;
}) {
	const label = (
		<>
			<ChartLineIcon data-icon="inline-start" />
			{plural(held, "series", "series")}
		</>
	);
	const version = isEditing(context) ? undefined : context.version;
	return version !== undefined || (isEditing(context) && !field.is_output) ? (
		<Badge
			variant="outline"
			className="hover:bg-muted"
			render={
				<Link
					to="/projects/$project/networks/$name/components/$type/series"
					params={{
						project: context.project,
						name: context.network,
						type: context.type,
					}}
					search={{ attribute: field.name, ...(version && { version }) }}
				/>
			}
		>
			{label}
		</Badge>
	) : (
		<Badge variant="outline">{label}</Badge>
	);
}

// What the import reads back as the component holds it: an unset field is empty, not
// its default, and a series or a curve is the label the import skips.
function exportValue(
	field: FieldDescription,
	row: DraftRow,
	context: Pick<ViewContext, "series" | "outputs">,
) {
	const timesteps = timestepsOf(field, row.key, context.series);
	if (timesteps !== undefined) {
		return seriesChip(timesteps);
	}
	const value = bodyOf(field, row, context)[field.name];
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	return value === null || value === undefined ? null : displayValue(value);
}

export const exportedRow = (row: DraftRow) => row.status !== "deleted";

function targetToken(
	reference: FieldReference | null,
	tokens: ReadonlyMap<string, string>,
): string | undefined {
	return reference?.component_types.length === 1
		? referenceTargets(reference, tokens)[0]?.token
		: undefined;
}

function Revertible({
	row,
	field,
	label,
	numeric,
	onRevert,
	children,
}: {
	row: DraftRow;
	field: string;
	label: string;
	numeric: boolean;
	onRevert: (() => void) | undefined;
	children: ReactNode;
}) {
	if (onRevert === undefined || !row.changed.includes(field)) {
		return children;
	}
	return (
		<span
			className={cn(
				"group/cell flex w-full items-center gap-1",
				numeric && "justify-end",
			)}
		>
			<button
				type="button"
				aria-label={`Revert ${label}`}
				title={`Revert ${label}`}
				onClick={(event) => {
					event.stopPropagation();
					onRevert();
				}}
				className={cn(
					"text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/cell:opacity-100",
					!numeric && "order-last",
				)}
			>
				<ArrowCounterClockwiseIcon className="size-3.5" />
			</button>
			<span className="min-w-0 truncate">{children}</span>
		</span>
	);
}

// The server's message for a refused save, verbatim, until that cell is edited.
function Refusal({
	type,
	row,
	field,
	children,
}: {
	type: string;
	row: DraftRow;
	field: string;
	children: ReactNode;
}) {
	const { refusals } = useComponentsEditor();
	const refusal = refusalAt(refusals, type, row.key, field);
	if (refusal === undefined) {
		return children;
	}
	return (
		<span title={refusal.message} className="flex w-full items-center">
			<span
				aria-hidden
				className="pointer-events-none absolute inset-0 bg-destructive/10 ring-2 ring-destructive ring-inset"
			/>
			<span className="min-w-0 flex-1">{children}</span>
			<span className="sr-only">Refused: {refusal.message}</span>
		</span>
	);
}

function refusalCell(
	context: ViewContext | GridContext,
	row: DraftRow,
	field: string,
	label: string,
	numeric: boolean,
	children: ReactNode,
) {
	return (
		<Refusal type={context.type} row={row} field={field}>
			<Revertible
				row={row}
				field={field}
				label={label}
				numeric={numeric}
				onRevert={
					isEditing(context) ? () => context.revert(row, field) : undefined
				}
			>
				{children}
			</Revertible>
		</Refusal>
	);
}

function FieldCell(props: DataGridCellProps<DraftRow>) {
	const { fields, context } = useGridScope();
	const colId = props.column?.getColId();
	const field = fields.find((candidate) => candidate.name === colId);
	const row = props.data;
	if (row === undefined || field === undefined) {
		return null;
	}
	const value = refusalCell(
		context,
		row,
		field.name,
		field.display_name,
		isNumeric(field),
		<FieldValue field={field} row={row} />,
	);
	const { openSeries } = context;
	if (
		openSeries !== undefined &&
		isEditing(context) &&
		canAddSeries(field, row, context.series)
	) {
		return (
			<span className="flex w-full items-center gap-2">
				<span className="min-w-0 flex-1">{value}</span>
				<Button
					variant="outline"
					size="icon-xs"
					aria-label={`Add series for ${field.name} of ${row.key}`}
					title="Add series"
					data-enter-skips=""
					onClick={(event) => {
						event.stopPropagation();
						openSeries(field, row);
					}}
				>
					<PlusIcon />
				</Button>
			</span>
		);
	}
	const pickable =
		isEditing(context) &&
		referenceTargets(field.references, context.tokens).length > 0;
	if (!pickable || !editableIn(field, context)(row)) {
		return value;
	}
	return (
		<span className="flex w-full items-center gap-1">
			<span className="min-w-0 flex-1">{value}</span>
			<button
				type="button"
				aria-label={`Choose ${field.display_name} for ${row.key}`}
				title={`Choose ${field.display_name}`}
				onClick={(event) => {
					event.stopPropagation();
					startEditing(props);
				}}
				className="shrink-0 rounded-sm text-muted-foreground/70 outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
			>
				<CaretDownIcon className="size-3.5" />
			</button>
		</span>
	);
}

function FieldValue({
	field,
	row,
}: {
	field: FieldDescription;
	row: DraftRow;
}) {
	const { context } = useGridScope();
	const data = bodyOf(field, row, context);
	const timesteps = timestepsOf(field, row.key, context.series);
	if (timesteps !== undefined) {
		const { openSeries } = context;
		return openSeries === undefined ? (
			<Badge variant="outline">
				<ChartLineIcon data-icon="inline-start" />
				{shownChip(timesteps)}
			</Badge>
		) : (
			<Badge
				variant="outline"
				className="cursor-pointer hover:bg-muted"
				render={
					<button
						type="button"
						aria-label={`Open the ${field.name} series of ${row.key}`}
						onClick={(event) => {
							event.stopPropagation();
							openSeries(field, row);
						}}
					/>
				}
			>
				<ChartLineIcon data-icon="inline-start" />
				{shownChip(timesteps)}
			</Badge>
		);
	}
	if (isBool(field)) {
		return (
			<BoolToggle
				name={`${field.display_name} of ${row.key}`}
				value={asBool(isSet(data, field.name) ? data[field.name] : null)}
				fallback={asBool(field.default)}
				resettable={field.required !== true}
				changed={isChanged(row, field, context)}
				disabled={
					field.is_output ||
					!isEditing(context) ||
					!editableIn(field, context)(row)
				}
				onChange={(value) => {
					if (isEditing(context)) {
						context.edit(row, field.name, value);
					}
				}}
			/>
		);
	}
	if (!isSet(data, field.name)) {
		return field.default === null ||
			field.default === "NaN" ||
			field.is_output ? (
			<span className="text-muted-foreground">—</span>
		) : (
			<span className="text-muted-foreground italic">
				{displayValue(field.default)}
			</span>
		);
	}
	const stored = data[field.name];
	if (inDegrees(field) && typeof stored === "number") {
		return (
			<Tooltip>
				<TooltipTrigger render={<span />}>
					{displayValue(toDegrees(stored))}
				</TooltipTrigger>
				<TooltipContent>{`${displayValue(stored)} radians`}</TooltipContent>
			</Tooltip>
		);
	}
	const value = displayValue(stored);
	const target = targetToken(field.references, context.tokens);
	if (target === undefined) {
		return <span>{value}</span>;
	}
	return (
		<Link
			to="/projects/$project/networks/$name/components/$type"
			params={{
				project: context.project,
				name: context.network,
				type: target,
			}}
			className="text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary dark:text-foreground dark:decoration-foreground/30"
		>
			{value}
		</Link>
	);
}

function headerSubtitle(
	field: FieldDescription,
	tokens: ReadonlyMap<string, string>,
): string | undefined {
	if (field.is_output) {
		const kind = isStatisticName(field.name) ? "statistic" : "output";
		const unit = displayUnit(field);
		return unit === null ? kind : `${unit} · ${kind}`;
	}
	if (field.unit !== null) {
		return field.unit;
	}
	const target = targetToken(field.references, tokens);
	return target === undefined || field.references === null
		? undefined
		: `→ ${field.references.component_types[0]}`;
}

function nameColumn(
	context: ViewContext | GridContext,
): DataGridColumn<DraftRow> {
	return {
		colId: "name",
		headerName: "Name",
		exportHeader: "name",
		valueGetter: ({ data }) => data?.body.name,
		cellRenderer: ({ data: row }: DataGridCellProps<DraftRow>) =>
			row === undefined
				? null
				: refusalCell(context, row, "name", "Name", false, row.body.name),
		pinned: "left",
		filter: "text",
		cellClass: (row) =>
			cn(
				"font-medium",
				row?.changed.includes("name") && CHANGED,
				row?.status === "created" && "shadow-[inset_3px_0_0_var(--success)]",
				row?.status === "deleted" &&
					"shadow-[inset_3px_0_0_var(--destructive)]",
			),
		width: NAME_WIDTH,
		...(isEditing(context) && {
			editable: (row: DraftRow) => row.status !== "deleted",
			editor: NameEditor,
		}),
	};
}

function editing(field: FieldDescription, context: GridContext) {
	const editable = editableIn(field, context);
	if (!isBool(field)) {
		const references =
			referenceTargets(field.references, context.tokens).length > 0;
		return { editable, editor: references ? ReferenceEditor : ValueEditor };
	}
	return {
		onSpace: (row: DraftRow) => {
			if (!editable(row)) {
				return false;
			}
			const value = isSet(row.body, field.name)
				? row.body[field.name]
				: field.default;
			context.edit(row, field.name, value !== true);
			return true;
		},
	};
}

// A series or a curve is not edited in a cell, nor is a row the draft deletes.
export function editableIn(
	field: FieldDescription,
	context: Pick<ViewContext, "series">,
) {
	return (row: DraftRow) => {
		const value = row.body[field.name];
		return (
			row.status !== "deleted" &&
			context.series[field.name]?.[row.key] === undefined &&
			(typeof value !== "object" || value === null)
		);
	};
}

// About 7px a character at the header's 12px, plus the cell padding and the filter
// button; a series chip, or a value beside "Add series", needs 190, a header
// holding a series count another 110, and its help button 24.
function columnWidth(
	field: FieldDescription,
	subtitle: string | undefined,
	series: TypeSeries,
): number {
	const longest = Math.max(field.display_name.length, subtitle?.length ?? 0);
	const header = Math.min(longest * 7 + 60, 240) + (field.description ? 24 : 0);
	const hasSeries = series[field.name] !== undefined;
	return Math.max(
		hasSeries ? header + 110 : header,
		!hasSeries && !isSeriesCapable(field) ? 110 : 190,
	);
}

function RowAction({
	label,
	tip,
	onClick,
	children,
}: {
	label: string;
	tip: string;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={label}
						onClick={onClick}
					/>
				}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent>{tip}</TooltipContent>
		</Tooltip>
	);
}

function actionsColumn(context: GridContext): DataGridColumn<DraftRow> {
	return {
		colId: "actions",
		headerName: "",
		pinned: "right",
		width: ACTIONS_WIDTH,
		exported: false,
		sortable: false,
		filter: false,
		cellClass: "flex items-center",
		cellRenderer: ({ data: row }: DataGridCellProps<DraftRow>) => {
			if (row === undefined) {
				return null;
			}
			if (row.status === "deleted") {
				return (
					<Button
						variant="ghost"
						size="xs"
						aria-label={`Restore ${row.key}`}
						onClick={() => context.restore(row)}
					>
						<ArrowCounterClockwiseIcon data-icon="inline-start" />
						Restore
					</Button>
				);
			}
			return (
				<>
					<RowAction
						label={`Edit ${row.key}`}
						tip="Edit this component"
						onClick={() => context.editRow(row)}
					>
						<PencilSimpleIcon />
					</RowAction>
					{row.status === "updated" && (
						<RowAction
							label={`Reset ${row.key}`}
							tip="Undo every change to this row"
							onClick={() => context.reset(row)}
						>
							<ArrowCounterClockwiseIcon />
						</RowAction>
					)}
					<RowAction
						label={`Duplicate ${row.key}`}
						tip="Duplicate this component"
						onClick={() => context.duplicate(row)}
					>
						<CopyIcon />
					</RowAction>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={`Delete ${row.key}`}
						title="Delete"
						onClick={() => context.remove(row)}
					>
						<TrashIcon />
					</Button>
				</>
			);
		},
	};
}

// Takes the room left between the last field and the pinned actions, so the row's
// lines and hover reach them.
const FILL_COLUMN: DataGridColumn<DraftRow> = {
	colId: "fill",
	headerName: "",
	flex: 1,
	minWidth: 0,
	resizable: false,
	suppressMovable: true,
	suppressNavigable: true,
	sortable: false,
	filter: false,
	exported: false,
};

const SELECTION_WIDTH = 44;
const NAME_WIDTH = 170;
const ACTIONS_WIDTH = 128;

// The shown fields plus each hidden one after them, in order, while the next one
// still fits in `width`.
export function fillToWidth(
	fields: readonly FieldDescription[],
	shown: ReadonlySet<string>,
	width: number,
	context: Pick<ViewContext, "series" | "tokens">,
	editing: boolean,
): Set<string> {
	const widthOf = (field: FieldDescription) =>
		columnWidth(field, headerSubtitle(field, context.tokens), context.series);
	let used =
		NAME_WIDTH +
		(editing ? SELECTION_WIDTH + ACTIONS_WIDTH : 0) +
		fields
			.filter((field) => shown.has(field.name))
			.reduce((sum, field) => sum + widthOf(field), 0);
	const filled = new Set(shown);
	for (const field of fields) {
		if (filled.has(field.name)) {
			continue;
		}
		used += widthOf(field);
		if (used > width) {
			break;
		}
		filled.add(field.name);
	}
	return filled;
}

// A ViewContext gives a read-only grid: no editors and no row actions.
export function componentColumns(
	fields: readonly FieldDescription[],
	visible: ReadonlySet<string>,
	context: ViewContext | GridContext,
): DataGridColumn<DraftRow>[] {
	return [
		nameColumn(context),
		...fields.map((field): DataGridColumn<DraftRow> => {
			const subtitle = headerSubtitle(field, context.tokens);
			const held = Object.keys(context.series[field.name] ?? {}).length;
			return {
				colId: field.name,
				headerName: field.display_name,
				headerSubtitle: subtitle,
				headerHint: context.headerNotes?.[field.name],
				...(held === 0 && !field.description
					? {}
					: {
							headerEnd: (
								<span className="flex items-center gap-1">
									{field.description && (
										<HelpPopover
											label={field.display_name}
											name={field.name}
											description={field.description}
										/>
									)}
									{held > 0 && (
										<SeriesCount field={field} held={held} context={context} />
									)}
								</span>
							),
						}),
				exportHeader: field.name,
				exportValue: (row) => exportValue(field, row, context),
				valueGetter: ({ data }) =>
					timestepsOf(field, data?.key, context.series) === undefined
						? sortValue(field, data, context)
						: null,
				...(context.series[field.name] === undefined
					? {}
					: {
							valueFormatter: ({ data, value }) => {
								const timesteps = timestepsOf(field, data?.key, context.series);
								return timesteps === undefined
									? String(value ?? "")
									: seriesChip(timesteps);
							},
						}),
				cellRenderer: FieldCell,
				// A cell shows set or default, which its sort value cannot tell apart.
				equals: () => false,
				filter: isNumeric(field) ? "number" : "text",
				numeric: isNumeric(field),
				hide: !visible.has(field.name),
				...(isStatisticName(field.name) && !visible.has(field.name)
					? { exported: false }
					: {}),
				width: columnWidth(field, subtitle, context.series),
				cellClass: (row) =>
					row !== undefined && isChanged(row, field, context)
						? CHANGED
						: field.is_output
							? OUTPUT
							: undefined,
				...(isEditing(context) && !field.is_output && editing(field, context)),
			};
		}),
		...(isEditing(context) ? [FILL_COLUMN, actionsColumn(context)] : []),
	];
}
