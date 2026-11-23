import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, type Ref, useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridColumnGroup,
	type DataGridHandle,
	type DataGridProps,
} from "@/components/data-grid";
import { GREY_BAND, GROUP_BANDS } from "@/features/components/constants";
import { useGroupLabels } from "@/features/components/use-group-labels";
import {
	isSet,
	type OutputValues,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import { shownNumber } from "@/lib/format-number";
import { LockIcon } from "@/ui/icons";

export interface ComponentGridProps
	extends Pick<
		DataGridProps<ComponentBody>,
		"selectOnArrival" | "scrollTo" | "onScrolledTo" | "compact" | "rowClasses"
	> {
	label: string;
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	rows: ComponentBody[];
	series: TypeSeries;
	outputs?: OutputValues;
	quickFilter?: string;
	rowFilter?: (row: ComponentBody) => boolean;
	noRows: ReactNode;
	onShownChange?: (count: number, filtered: boolean) => void;
	// The Identity group's columns, in place of the locked name.
	identity?: DataGridColumn<ComponentBody>[];
	ref?: Ref<DataGridHandle>;
}

const NO_OUTPUTS: OutputValues = {};

const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

const rowId = (row: ComponentBody) => row.name;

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

// A number field's "NaN" is the framework's word for no value; a text field's is text,
// and its empty string is no value.
function hasNoValue(field: FieldDescription, value: unknown) {
	if (value === null || value === undefined) return true;
	return isNumeric(field)
		? value === "NaN" || (typeof value === "number" && Number.isNaN(value))
		: value === "";
}

function shownOf(
	field: FieldDescription,
	row: ComponentBody,
	series: TypeSeries,
	i18n: I18n,
	words: Words,
): Shown {
	const steps = stepsOf(series, field.name, row.name);
	if (steps !== undefined) return { kind: "series", text: words.series(steps) };
	const own = isSet(row, field.name);
	const value = own ? row[field.name] : field.default;
	if (hasNoValue(field, value)) return { kind: "none" };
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
	series: TypeSeries,
) {
	const steps = stepsOf(series, field.name, row.name);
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
	return Math.max(
		headerWidth(field),
		Object.hasOwn(series, field.name) ? 190 : 136,
	);
}

// The header's name, unit, padding and filter button: fitting a column to its content
// measures the cells, as the header renders after it.
function headerWidth(field: FieldDescription): number {
	return (field.name.length + (field.unit?.length ?? 0)) * 7.5 + 72;
}

export function ComponentGrid({
	label,
	fields,
	visible,
	rows,
	series,
	outputs = NO_OUTPUTS,
	quickFilter,
	rowFilter,
	noRows,
	onShownChange,
	identity,
	ref,
	...grid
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
				outputs[row.name] === undefined
					? row
					: { ...row, ...outputs[row.name] },
			),
		[rows, outputs],
	);
	const columns = useMemo(() => {
		const words: Words = {
			yes: t`True`,
			no: t`False`,
			series: (steps) =>
				plural(steps, { one: "Series · # step", other: "Series · # steps" }),
			curve: (points) =>
				plural(points, { one: "Curve · # point", other: "Curve · # points" }),
		};
		const shown = (field: FieldDescription, row: ComponentBody | undefined) =>
			row === undefined
				? ({ kind: "none" } as const)
				: shownOf(field, row, series, i18n, words);
		const fieldColumn = (
			field: FieldDescription,
		): DataGridColumn<ComponentBody> => ({
			colId: field.name,
			headerName: field.name,
			headerHint: field.display_name,
			...(field.unit === null ? {} : { headerUnit: field.unit }),
			// Sort and the column filter take the number a numeric cell shows, and the
			// text any other shows; a series, a dash or a numeric field's curve is no
			// value, as a text among the numbers would break the sort.
			valueGetter: ({ data }) => {
				const cell = shown(field, data);
				if (cell.kind === "none" || cell.kind === "series") return null;
				if (isNumeric(field)) {
					if (typeof cell.value === "number") return cell.value;
					return cell.value === "Infinity" || cell.value === "-Infinity"
						? Number(cell.value)
						: null;
				}
				return cell.text;
			},
			// Matches "1500" as well as the "1,500" the cell shows.
			getQuickFilterText: ({ data }) => {
				const cell = shown(field, data);
				if (cell.kind === "none") return "";
				return cell.kind !== "series" && typeof cell.value === "number"
					? `${cell.text} ${cell.value}`
					: cell.text;
			},
			cellRenderer: ({ data }: DataGridCellProps<ComponentBody>) => {
				const cell = shown(field, data);
				if (cell.kind === "none") {
					return <span className="text-foreground-faint">—</span>;
				}
				return (
					<span
						className={
							cell.kind === "series"
								? "text-foreground-secondary"
								: cell.kind === "default"
									? "text-foreground-faint italic"
									: undefined
						}
					>
						{cell.text}
					</span>
				);
			},
			exportValue: (row) => exportValue(field, row, series),
			// A cell shows set or default, which its value cannot tell apart.
			equals: () => false,
			filter: isNumeric(field) ? "number" : "text",
			numeric: isNumeric(field),
			hide: !visible.has(field.name),
			initialWidth: columnWidth(field, series),
			minWidth: headerWidth(field),
			...(field.is_output && { cellClass: "text-foreground-secondary" }),
		});
		const groups: DataGridColumnGroup<ComponentBody>[] = [];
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
				muted: true,
				children: identity ?? [
					{
						colId: "name",
						headerName: "name",
						field: "name",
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
						minWidth: 160,
						cellClass: "font-medium",
					} satisfies DataGridColumn<ComponentBody>,
				],
			},
			...groups,
		];
	}, [shownFields, visible, series, labels, identity, t, i18n]);

	return (
		<DataGrid<ComponentBody>
			{...grid}
			ref={ref}
			aria-label={label}
			look="sheet"
			fitContent
			framed={false}
			columns={columns}
			rows={shownRows}
			rowId={rowId}
			quickFilter={quickFilter}
			rowFilter={rowFilter}
			onShownChange={onShownChange}
			noRows={noRows}
		/>
	);
}
