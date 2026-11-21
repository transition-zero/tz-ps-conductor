import type { I18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, type Ref, useMemo, useRef } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridColumnGroup,
	type DataGridHandle,
} from "@/components/data-grid";
import { GREY_BAND, GROUP_BANDS } from "@/features/components/constants";
import { ReferenceEditor } from "@/features/components/reference-editor";
import {
	type EditScope,
	EditScopeContext,
} from "@/features/components/use-edit-scope";
import { useGroupLabels } from "@/features/components/use-group-labels";
import {
	SetCellsContext,
	type TypeNoun,
	useRangeWrites,
} from "@/features/components/use-range-writes";
import {
	isSet,
	isTrueFalse,
	type OutputValues,
	referenceTargets,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import { ValueEditor } from "@/features/components/value-editor";
import type { DraftRow } from "@/features/drafts/draft";
import type { BatchRefusal } from "@/features/drafts/utils";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { LockIcon, Undo2Icon } from "@/ui/icons";
import { Switch } from "@/ui/switch";

export interface ComponentGridProps {
	label: string;
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	rows: DraftRow[];
	series: TypeSeries;
	outputs: OutputValues;
	quickFilter: string;
	rowFilter?: (row: DraftRow) => boolean;
	noRows: ReactNode;
	onShownChange: (count: number) => void;
	// Absent on an earlier version, whose grid edits nothing.
	editing?: EditScope;
	// The last save's refusals of this type, each shown on its cell.
	refusals?: readonly BatchRefusal[];
	// The keys of the ticked rows; a grid that edits nothing has no checkboxes.
	ticked?: readonly string[];
	onTickedChange?: (keys: string[]) => void;
	// The keys of the ticked rows the grid shows, which the menu's Delete counts.
	shownTicked?: readonly string[];
	onShownTickedChange?: (keys: string[]) => void;
	noun: TypeNoun;
	focusCell?: { rowId: string; colId: string };
	ref?: Ref<DataGridHandle>;
}

const NO_REFUSALS: readonly BatchRefusal[] = [];
const NO_TICKS: readonly string[] = [];

// The server's text, as received, on the cell it refused. A refusal of no field is
// shown on the name.
function Refused({
	refusals,
	row,
	field,
	children,
}: {
	refusals: readonly BatchRefusal[];
	row: string;
	field: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const refusal = refusals.find(
		(each) => each.entry.name === row && (each.field ?? "name") === field,
	);
	if (refusal === undefined) return children;
	return (
		<span
			title={refusal.message}
			className="flex w-full min-w-0 items-center gap-1 text-destructive"
		>
			<span
				aria-hidden
				className="pointer-events-none absolute inset-y-0 start-0 w-0.5 bg-destructive"
			/>
			{children}
			<span className="sr-only">{t`Refused: ${refusal.message}`}</span>
		</span>
	);
}

const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

const rowId = (row: DraftRow) => row.key;

const sameKeys = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((key, at) => key === b[at]);

type Words = {
	yes: string;
	no: string;
	series: (steps: number) => string;
	curve: (points: number) => string;
};

// What a cell shows: its series, its own value, the field's default, or nothing.
type Shown =
	| { kind: "series"; text: string }
	| { kind: "value" | "default"; text: string; value: unknown }
	| { kind: "none" };

function hasNoValue(value: unknown) {
	return (
		value === null ||
		value === undefined ||
		value === "NaN" ||
		(typeof value === "number" && Number.isNaN(value))
	);
}

function shownOf(
	field: FieldDescription,
	row: ComponentBody,
	key: string,
	series: TypeSeries,
	i18n: I18n,
	words: Words,
): Shown {
	const steps = stepsOf(series, field.name, key);
	if (steps !== undefined) return { kind: "series", text: words.series(steps) };
	const own = isSet(row, field.name);
	const value = own ? row[field.name] : field.default;
	if (hasNoValue(value)) return { kind: "none" };
	const text =
		typeof value === "number"
			? shownNumber(i18n, value)
			: typeof value === "boolean"
				? value
					? words.yes
					: words.no
				: typeof value === "object" && value !== null
					? words.curve(Object.keys(value).length)
					: String(value);
	return { kind: own ? "value" : "default", text, value };
}

// What the import reads back as the component holds it: an unset field is empty, not
// its default, and a series or a curve is the label the import skips.
function exportValue(
	field: FieldDescription,
	row: ComponentBody,
	key: string,
	series: TypeSeries,
) {
	const steps = stepsOf(series, field.name, key);
	if (steps !== undefined) return `series · ${steps}`;
	const value = row[field.name];
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	if (typeof value === "object" && value !== null) {
		return `curve · ${Object.keys(value).length} points`;
	}
	return null;
}

// About 7px a character of the header's 12.5px type, plus padding and the filter
// button; a series label needs 190.
function columnWidth(field: FieldDescription, series: TypeSeries): number {
	const header = (field.name.length + (field.unit?.length ?? 0)) * 7 + 64;
	return Math.max(header, Object.hasOwn(series, field.name) ? 190 : 136);
}

// The design's corner on a cell the draft changes, or on the name of a row it adds.
function DraftMark() {
	return (
		<span
			aria-hidden
			data-drafted=""
			className="pointer-events-none absolute end-0 top-0 size-0 border-s-7 border-t-7 border-s-transparent border-t-warning"
		/>
	);
}

// A cell holds a series, a curve or an output, none of which it edits, and a row the
// draft deletes edits nothing.
function editableIn(field: FieldDescription, series: TypeSeries) {
	return (row: DraftRow) => {
		const value = row.body[field.name];
		return (
			!field.is_output &&
			row.status !== "deleted" &&
			stepsOf(series, field.name, row.key) === undefined &&
			(typeof value !== "object" || value === null)
		);
	};
}

export function ComponentGrid({
	label,
	fields,
	visible,
	rows,
	series,
	outputs,
	quickFilter,
	rowFilter,
	noRows,
	onShownChange,
	editing,
	refusals = NO_REFUSALS,
	ticked = NO_TICKS,
	onTickedChange,
	shownTicked = NO_TICKS,
	onShownTickedChange,
	noun,
	focusCell,
	ref,
}: ComponentGridProps) {
	const { t, i18n } = useLingui();
	const labels = useGroupLabels();
	// An output reads the solve beside the row, and is never its field's default.
	const shownFields = useMemo(
		() =>
			fields.map((each) =>
				each.is_output ? { ...each, default: null } : each,
			),
		[fields],
	);
	const shownRows = useMemo(
		() =>
			rows.map((row) =>
				outputs[row.key] === undefined
					? row
					: { ...row, body: { ...row.body, ...outputs[row.key] } },
			),
		[rows, outputs],
	);
	const writes = useRangeWrites({
		editing,
		rows,
		fields,
		series,
		ticked,
		shownTicked,
		noun,
	});
	const onSelectionChange = useMemo(
		() =>
			editing === undefined || onTickedChange === undefined
				? undefined
				: (chosen: DraftRow[]) => onTickedChange(chosen.map(rowId)),
		[editing, onTickedChange],
	);
	// The grid reports on every filter keystroke, mostly with the same ticks.
	const lastShown = useRef<readonly string[]>(shownTicked);
	const onShownSelectionChange = useMemo(
		() =>
			editing === undefined || onShownTickedChange === undefined
				? undefined
				: (shown: DraftRow[]) => {
						const keys = shown.map(rowId);
						if (sameKeys(keys, lastShown.current)) return;
						lastShown.current = keys;
						onShownTickedChange(keys);
					},
		[editing, onShownTickedChange],
	);
	const editable = editing !== undefined;
	const tokens = editing?.tokens;
	const columns = useMemo(() => {
		const words: Words = {
			yes: t`True`,
			no: t`False`,
			series: (steps) => {
				const count = i18n.number(steps);
				return t`Series · ${count} steps`;
			},
			curve: (points) => {
				const count = i18n.number(points);
				return t`Curve · ${count} points`;
			},
		};
		const shown = (field: FieldDescription, row: DraftRow | undefined) =>
			row === undefined
				? ({ kind: "none" } as const)
				: shownOf(field, row.body, row.key, series, i18n, words);
		const savedText = (field: FieldDescription, row: DraftRow) => {
			const saved = row.saved?.[field.name];
			const text =
				saved === null || saved === undefined
					? t`empty`
					: typeof saved === "number"
						? shownNumber(i18n, saved)
						: typeof saved === "boolean"
							? saved
								? words.yes
								: words.no
							: String(saved);
			return t`Draft · saved value ${text}`;
		};
		const fieldColumn = (field: FieldDescription): DataGridColumn<DraftRow> => {
			const canEdit = editableIn(field, series);
			const isBool = isTrueFalse(field);
			const picks =
				tokens !== undefined &&
				referenceTargets(field.references, tokens).length > 0;
			return {
				colId: field.name,
				headerName: field.name,
				headerHint: field.display_name,
				...(field.unit === null ? {} : { headerUnit: field.unit }),
				// Sort and the column filter take the number a numeric cell shows, and the
				// text any other shows; a series or a dash is no value.
				valueGetter: ({ data }) => {
					const cell = shown(field, data);
					if (cell.kind === "none" || cell.kind === "series") return null;
					return isNumeric(field) && typeof cell.value === "number"
						? cell.value
						: cell.text;
				},
				getQuickFilterText: ({ data }) => {
					const cell = shown(field, data);
					return cell.kind === "none" ? "" : cell.text;
				},
				cellRenderer: ({ data }: DataGridCellProps<DraftRow>) => {
					if (data === undefined) return null;
					const cell = shown(field, data);
					const changed = data.changed.includes(field.name);
					const plain =
						isBool && editing !== undefined && canEdit(data) ? (
							<Switch
								aria-label={t`${field.display_name} of ${data.key}`}
								checked={"value" in cell && cell.value === true}
								onCheckedChange={(checked) =>
									editing.edit(data, field.name, checked)
								}
							/>
						) : cell.kind === "none" ? (
							<span className="text-muted-foreground">—</span>
						) : (
							<span
								className={cn(
									"min-w-0 truncate",
									cell.kind === "series" && "text-foreground-secondary",
									cell.kind === "default" && "text-muted-foreground italic",
								)}
							>
								{cell.text}
							</span>
						);
					const value = (
						<Refused refusals={refusals} row={data.key} field={field.name}>
							{plain}
						</Refused>
					);
					if (!changed) return value;
					return (
						<span
							title={savedText(field, data)}
							className={cn(
								"group/cell flex w-full items-center gap-1",
								isNumeric(field) && "justify-end",
							)}
						>
							<DraftMark />
							{editing !== undefined && (
								<button
									type="button"
									aria-label={t`Revert ${field.display_name}`}
									onClick={(event) => {
										event.stopPropagation();
										editing.revert(data, field.name);
									}}
									className={cn(
										"text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:opacity-100 group-hover/cell:opacity-100",
										!isNumeric(field) && "order-last",
									)}
								>
									<Undo2Icon className="size-3.5" />
								</button>
							)}
							{value}
						</span>
					);
				},
				exportValue: (row) => exportValue(field, row.body, row.key, series),
				// A cell shows set or default, which its value cannot tell apart.
				equals: () => false,
				filter: isNumeric(field) ? "number" : "text",
				numeric: isNumeric(field),
				hide: !visible.has(field.name),
				initialWidth: columnWidth(field, series),
				...(field.is_output && { cellClass: "text-foreground-secondary" }),
				...(editable &&
					!isBool && {
						editable: canEdit,
						editor: picks ? ReferenceEditor : ValueEditor,
					}),
				...(editing !== undefined &&
					isBool && {
						onSpace: (row: DraftRow) => {
							if (!canEdit(row)) return false;
							const value = isSet(row.body, field.name)
								? row.body[field.name]
								: field.default;
							editing.edit(row, field.name, value !== true);
							return true;
						},
					}),
			};
		};
		const groups: DataGridColumnGroup<DraftRow>[] = [];
		for (const field of shownFields) {
			const key = field.group ?? "other";
			const last = groups.at(-1);
			if (last?.groupId === key) last.children.push(fieldColumn(field));
			else {
				groups.push({
					groupId: key,
					headerName: labels[key],
					band: (field.group && GROUP_BANDS[field.group]) ?? GREY_BAND,
					children: [fieldColumn(field)],
				});
			}
		}
		return [
			{
				groupId: "identity",
				headerName: t`Identity`,
				band: GREY_BAND,
				children: [
					{
						colId: "name",
						headerName: "name",
						valueGetter: ({ data }) => data?.body.name,
						cellRenderer: ({ data }: DataGridCellProps<DraftRow>) =>
							data === undefined ? null : (
								<Refused refusals={refusals} row={data.key} field="name">
									{data.status === "created" && <DraftMark />}
									{data.body.name}
								</Refused>
							),
						exportValue: (row) => row.body.name,
						headerEnd: (
							<LockIcon
								role="img"
								aria-label={t`Every component needs a name`}
								className="size-3 shrink-0 text-foreground-faint"
							/>
						),
						pinned: "left",
						filter: "text",
						initialWidth: 170,
						cellClass: "font-medium",
					} satisfies DataGridColumn<DraftRow>,
				],
			},
			...groups,
		];
	}, [
		shownFields,
		visible,
		series,
		labels,
		t,
		i18n,
		editing,
		editable,
		tokens,
		refusals,
	]);

	return (
		<EditScopeContext value={editing}>
			<SetCellsContext value={writes?.set}>
				<DataGrid<DraftRow>
					ref={ref}
					aria-label={label}
					look="sheet"
					framed={false}
					columns={columns}
					rows={shownRows}
					rowId={rowId}
					quickFilter={quickFilter}
					rowFilter={rowFilter}
					onShownChange={onShownChange}
					noRows={noRows}
					focusCell={focusCell}
					onSelectionChange={onSelectionChange}
					onShownSelectionChange={onShownSelectionChange}
					selected={onSelectionChange && ticked}
					cellRange
					onCellRangeClear={writes?.clear}
					onCellRangeFillDown={writes?.fillDown}
					onCellRangeSpace={writes?.space}
					onPaste={writes?.paste}
					menuItems={writes?.menuItems}
				/>
			</SetCellsContext>
			{writes?.dialog}
		</EditScopeContext>
	);
}
