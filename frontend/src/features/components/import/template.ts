import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import Papa from "papaparse";
import { guardFormula } from "#/lib/formula-guard";
import { gridFields } from "../grid/grid-fields";

// No port-family member: a family is open-ended, so a row that needs one adds its
// column, which the import maps by the family's pattern.
export function componentTemplate(
	description: ComponentTypeDescription,
): string {
	return Papa.unparse({
		fields: [
			"name",
			...gridFields(description, []).map((field) => guardFormula(field.name)),
		],
		data: [],
	});
}
