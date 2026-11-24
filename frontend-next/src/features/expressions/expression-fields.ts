import type { ComponentTypeSummaryPage } from "@tz-ps-conductor/sdk/generated/model/componentTypeSummaryPage";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { FrameworkMeasures } from "@tz-ps-conductor/sdk/generated/model/frameworkMeasures";
import type { MeasureDescription } from "@tz-ps-conductor/sdk/generated/model/measureDescription";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";

// Ported from frontend/src/features/networks/expression-fields.ts and measures.ts.

/** The fields of `componentType`, once the type listing gives its token. */
export function typeFieldsQueryOptions(
	framework: string,
	types: ComponentTypeSummaryPage | undefined,
	componentType: string | undefined,
) {
	const token = types?.items.find(
		({ component_type }) => component_type === componentType,
	)?.url_token;
	return {
		...getGetFrameworkComponentTypeQueryOptions(framework, token ?? ""),
		enabled: token !== undefined,
	};
}

/**
 * The field a filter key reads: a type with no `bus` is filtered by its `bus0`, as the
 * API reads the key.
 */
export function fieldOfFilterKey(
	fields: readonly FieldDescription[],
	key: string,
): FieldDescription | undefined {
	const named = fields.find(({ name }) => name === key);
	return (
		named ??
		(key === "bus" ? fields.find(({ name }) => name === "bus0") : undefined)
	);
}

/** The one component type a field references, which a step through it reaches. */
export function targetOf(
	field: FieldDescription | undefined,
): string | undefined {
	const references = field?.references;
	if (
		references == null ||
		references.kind !== "component" ||
		references.type_from_field !== null ||
		references.component_types.length !== 1
	) {
		return undefined;
	}
	return references.component_types[0];
}

export function isNumeric(field: FieldDescription): boolean {
	return field.value_type === "float" || field.value_type === "int";
}

export function measuresOf(
	published: FrameworkMeasures | undefined,
): MeasureDescription[] {
	return published === undefined
		? []
		: [...published.measures, ...published.built_ins];
}
