import type { BulkRow } from "#/features/costs/cost-calculator-panel";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { DraftRow } from "../draft/draft";
import { editableIn } from "./columns";
import { finiteIn } from "./editors";
import type { TypeSeries } from "./grid-fields";

export function bulkRows(
	rows: readonly DraftRow[],
	field: FieldDescription,
	lengthField: FieldDescription | undefined,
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
