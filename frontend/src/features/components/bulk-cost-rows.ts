import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { finiteIn } from "#/features/costs/cost-calculator-helper";
import type { BulkRow } from "#/features/costs/cost-calculator-panel";
import type { DraftRow } from "./draft/draft";
import { editableIn } from "./grid/columns";
import type { TypeSeries } from "./grid/grid-fields";

export function bulkRows(
	rows: readonly DraftRow[],
	field: FieldDescription,
	lengthField: FieldDescription | undefined,
	maxHoursField: FieldDescription | undefined,
	series: TypeSeries,
): BulkRow[] {
	const editable = editableIn(field, { series });
	return rows.map((row) => ({
		key: row.key,
		lengthKm:
			lengthField === undefined
				? 0
				: (finiteIn(row.body, lengthField.name) ??
					(Number(lengthField.default) || 0)),
		lengthSet:
			lengthField !== undefined &&
			finiteIn(row.body, lengthField.name) !== undefined,
		maxHours:
			maxHoursField === undefined
				? 0
				: (finiteIn(row.body, maxHoursField.name) ??
					(Number(maxHoursField.default) || 0)),
		maxHoursSet:
			maxHoursField !== undefined &&
			finiteIn(row.body, maxHoursField.name) !== undefined,
		overnightCostSet: finiteIn(row.body, "overnight_cost") !== undefined,
		...(editable(row)
			? {}
			: {
					skip: `${field.display_name} is a ${
						series[field.name]?.[row.key] === undefined ? "curve" : "series"
					}`,
				}),
	}));
}
