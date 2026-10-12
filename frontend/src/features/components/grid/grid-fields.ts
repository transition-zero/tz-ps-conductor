import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";

// attribute -> component name -> number of timesteps
export type TypeSeries = Readonly<
	Record<string, Readonly<Record<string, number>>>
>;

export const NO_SERIES: TypeSeries = {};

export const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

export const isSeriesCapable = (field: FieldDescription) =>
	field.series_support !== "none" && !field.is_output;

export function isSet(row: ComponentBody, key: string): boolean {
	const value = row[key];
	return value !== undefined && value !== null;
}

const isPortNumber = (suffix: string) => /^\d+$/.test(suffix);

// A member's suffix is what follows the family name: PyPSA's port number (`2` in
// `bus2`) or Calliope's dimensions (`[costs=monetary]`).
function memberSuffix(familyName: string, key: string): string {
	return key.startsWith(familyName) ? key.slice(familyName.length) : key;
}

function memberField(
	base: FieldDescription,
	key: string,
	suffix: string,
): FieldDescription {
	const display =
		isPortNumber(suffix) && /\d+$/.test(base.display_name)
			? base.display_name.replace(/\d+$/, suffix)
			: `${base.display_name} ${suffix}`;
	return { ...base, name: key, display_name: display, required: false };
}

// Port numbers in number order, so `bus10` follows `bus3`; anything else in
// code-point order of the name, as the API lists components.
function compareSuffixes(a: string, b: string): number {
	if (isPortNumber(a) && isPortNumber(b)) {
		return Number(a) - Number(b);
	}
	return a < b ? -1 : a > b ? 1 : 0;
}

// An output named for an input with `_opt` (`p_nom_opt`) is that input's optimised
// value, so it sits beside it.
function besideItsInput(
	fields: readonly FieldDescription[],
): FieldDescription[] {
	const inputs = new Set(
		fields.filter((field) => !field.is_output).map((field) => field.name),
	);
	const paired = new Map(
		fields
			.filter(
				(field) =>
					field.is_output &&
					field.name.endsWith("_opt") &&
					inputs.has(field.name.slice(0, -"_opt".length)),
			)
			.map((field) => [field.name.slice(0, -"_opt".length), field]),
	);
	const moved = new Set([...paired.values()]);
	return fields.flatMap((field) => {
		if (moved.has(field)) {
			return [];
		}
		const output = paired.get(field.name);
		return output === undefined ? [field] : [field, output];
	});
}

// The input fields a row may carry, in declared order, each port-family member a
// row or `series` holds (a name the family's published `pattern` matches) placed
// after its family's base, and with `outputs` the output fields and output family
// members too, except that an `_opt` output follows its input.
export function gridFields(
	description: ComponentTypeDescription,
	rows: readonly ComponentBody[],
	{
		outputs = false,
		series = NO_SERIES,
	}: { outputs?: boolean; series?: TypeSeries } = {},
): FieldDescription[] {
	const keys = new Set([
		...rows.flatMap((row) => Object.keys(row)),
		...Object.keys(series),
	]);
	const membersByBase = new Map<string, FieldDescription[]>();
	for (const family of description.port_families) {
		const base = description.fields.find((field) => field.name === family.base);
		if ((!family.input && !outputs) || base === undefined) {
			continue;
		}
		const pattern = new RegExp(family.pattern);
		const members = [...keys]
			.filter((key) => pattern.test(key))
			.map((key) => ({ key, suffix: memberSuffix(family.name, key) }))
			.sort((a, b) => compareSuffixes(a.suffix, b.suffix))
			.map(({ key, suffix }) => ({
				...memberField(base, key, suffix),
				references: family.references,
			}));
		membersByBase.set(family.base, members);
	}
	return besideItsInput(
		description.fields.filter((field) => outputs || !field.is_output),
	).flatMap((field) => [field, ...(membersByBase.get(field.name) ?? [])]);
}

// Pass `series` where a series is the field's point, as in a solved grid; elsewhere
// a field only a series holds is left to the column chooser.
export function defaultColumns(
	fields: readonly FieldDescription[],
	rows: readonly ComponentBody[],
	series: TypeSeries = {},
): Set<string> {
	return new Set(
		fields
			.filter(
				(field) =>
					field.required === true ||
					series[field.name] !== undefined ||
					rows.some((row) => isSet(row, field.name)),
			)
			.map((field) => field.name),
	);
}
