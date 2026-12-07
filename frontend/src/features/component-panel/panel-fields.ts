import type {
	ComponentBody,
	ComponentTypeDescription,
	FieldDescription,
	ParameterGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { isSet } from "@/features/components/utils";

export interface PanelField {
	field: FieldDescription;
	group: ParameterGroup | null;
	required: boolean;
	// Shown in its group's Set view whether it holds a value or not.
	usual: boolean;
	// A port-family member, not one of the type's own fields.
	port: boolean;
}

export const namesCarrier = (field: FieldDescription) =>
	field.references?.component_types.includes("Carrier") ?? false;

/**
 * The panel's fields, each with its group and whether its group's Set view shows it.
 * `fields` are as `gridFields` gives them; `held`, the fields this component holds as a
 * series; `shownColumns`, the grid's shown columns, empty where there is no grid.
 */
export function panelFields(
	description: ComponentTypeDescription,
	fields: readonly FieldDescription[],
	body: ComponentBody | undefined,
	held: ReadonlySet<string>,
	shownColumns: ReadonlySet<string>,
): PanelField[] {
	const own = new Set(description.fields.map((each) => each.name));
	return fields.map((field) => {
		const port = !own.has(field.name);
		return {
			field,
			group: field.group,
			required: field.required === true,
			usual:
				field.default_rank !== null ||
				(body !== undefined && isSet(body, field.name)) ||
				held.has(field.name) ||
				port ||
				shownColumns.has(field.name),
			port,
		};
	});
}

export const panelFieldId = (field: string) => `add-panel-${field}`;
