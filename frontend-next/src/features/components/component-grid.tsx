import { useLingui } from "@lingui/react/macro";
import type {
	ComponentBody,
	FieldDescription,
	ParameterGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, type Ref, useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridColumnGroup,
	type DataGridHandle,
} from "@/components/data-grid";
import { useGroupLabels } from "@/features/components/use-group-labels";
import {
	isSet,
	type OutputValues,
	type TypeSeries,
} from "@/features/components/utils";

export interface ComponentGridProps {
	label: string;
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	rows: ComponentBody[];
	series: TypeSeries;
	outputs: OutputValues;
	quickFilter: string;
	noRows: ReactNode;
	onShownChange: (count: number) => void;
	ref?: Ref<DataGridHandle>;
}

const BANDS: Partial<Record<ParameterGroup, string>> = {
	basics: "var(--color-group-basics)",
	electrical: "var(--color-group-electrical)",
	capacity: "var(--color-group-capacity)",
	costs: "var(--color-group-costs)",
	operation: "var(--color-group-operation)",
	unit_commitment: "var(--color-group-unit-commitment)",
	maintenance: "var(--color-group-maintenance)",
	time: "var(--color-group-time)",
};

// Identity, and a group the design gives no colour, take a grey that follows the theme.
const GREY_BAND =
	"color-mix(in srgb, var(--foreground) 30%, var(--background))";

const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

const rowId = (row: ComponentBody) => row.name;

// A series is the label the import skips; an unset field is empty, not its default.
function exportValue(
	field: FieldDescription,
	row: ComponentBody,
	series: TypeSeries,
) {
	const steps = series[field.name]?.[row.name];
	if (steps !== undefined) return `series · ${steps}`;
	const value = row[field.name];
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	return value === null || value === undefined ? null : JSON.stringify(value);
}

function sortValue(field: FieldDescription, row: ComponentBody | undefined) {
	if (row === undefined) return null;
	const value = isSet(row, field.name) ? row[field.name] : field.default;
	if (value === null || value === undefined) return null;
	if (isNumeric(field)) {
		return typeof value === "number" || typeof value === "string"
			? Number(value)
			: null;
	}
	return typeof value === "object" ? JSON.stringify(value) : String(value);
}

// About 7px a character of the header's 12.5px type, plus padding and the filter
// button; a series label needs 190.
function columnWidth(field: FieldDescription, series: TypeSeries): number {
	const header = (field.name.length + (field.unit?.length ?? 0)) * 7 + 64;
	return Math.max(header, series[field.name] === undefined ? 136 : 190);
}

export function ComponentGrid({
	label,
	fields,
	visible,
	rows,
	series,
	outputs,
	quickFilter,
	noRows,
	onShownChange,
	ref,
}: ComponentGridProps) {
	const { t } = useLingui();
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
		const fieldColumn = (
			field: FieldDescription,
		): DataGridColumn<ComponentBody> => ({
			colId: field.name,
			headerName: field.name,
			...(field.unit === null ? {} : { headerUnit: field.unit }),
			valueGetter: ({ data }) =>
				data !== undefined && series[field.name]?.[data.name] !== undefined
					? null
					: sortValue(field, data),
			cellRenderer: ({ data }: DataGridCellProps<ComponentBody>) =>
				data === undefined ? null : (
					<FieldValue field={field} row={data} series={series} />
				),
			getQuickFilterText: ({ data }) => {
				const value = data?.[field.name];
				return value === null || value === undefined ? "" : String(value);
			},
			exportValue: (row) => exportValue(field, row, series),
			// A cell shows set or default, which its sort value cannot tell apart.
			equals: () => false,
			filter: isNumeric(field) ? "number" : "text",
			numeric: isNumeric(field),
			hide: !visible.has(field.name),
			width: columnWidth(field, series),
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
					band: (field.group && BANDS[field.group]) ?? GREY_BAND,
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
						field: "name",
						pinned: "left",
						filter: "text",
						width: 170,
						cellClass: "font-medium",
					} satisfies DataGridColumn<ComponentBody>,
				],
			},
			...groups,
		];
	}, [shownFields, visible, series, labels, t]);

	return (
		<DataGrid<ComponentBody>
			ref={ref}
			aria-label={label}
			look="sheet"
			framed={false}
			columns={columns}
			rows={shownRows}
			rowId={rowId}
			quickFilter={quickFilter}
			onShownChange={onShownChange}
			noRows={noRows}
		/>
	);
}

function FieldValue({
	field,
	row,
	series,
}: {
	field: FieldDescription;
	row: ComponentBody;
	series: TypeSeries;
}) {
	const { t, i18n } = useLingui();
	const steps = series[field.name]?.[row.name];
	if (steps !== undefined) {
		const count = i18n.number(steps);
		return (
			<span className="text-foreground-secondary">{t`Series · ${count} steps`}</span>
		);
	}
	const text = (value: unknown) => {
		if (typeof value === "number") return i18n.number(value);
		if (typeof value === "boolean") return value ? t`True` : t`False`;
		if (typeof value === "object" && value !== null) {
			const points = i18n.number(Object.keys(value).length);
			return t`Curve · ${points} points`;
		}
		return String(value);
	};
	if (!isSet(row, field.name)) {
		return field.default === null || field.default === "NaN" ? (
			<span className="text-muted-foreground">—</span>
		) : (
			<span className="text-muted-foreground italic">
				{text(field.default)}
			</span>
		);
	}
	return <span>{text(row[field.name])}</span>;
}
