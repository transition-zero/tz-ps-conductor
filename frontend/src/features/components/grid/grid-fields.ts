import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import type { ReferenceTarget } from "../reference-command";

// attribute -> component name -> number of timesteps
export type TypeSeries = Readonly<
	Record<string, Readonly<Record<string, number>>>
>;

export const NO_SERIES: TypeSeries = {};

export function referenceTargets(
	reference: FieldReference | null,
	tokens: ReadonlyMap<string, string>,
): ReferenceTarget[] {
	if (reference?.kind !== "component") {
		return [];
	}
	return reference.component_types.flatMap((componentType) => {
		const token = tokens.get(componentType);
		return token === undefined ? [] : [{ componentType, token }];
	});
}

export const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

export const isSeriesCapable = (field: FieldDescription) =>
	field.series_support !== "none" && !field.is_output;

export function isSet(row: ComponentBody, key: string): boolean {
	const value = row[key];
	return value !== undefined && value !== null;
}

export function asBool(value: unknown): boolean | null {
	return typeof value === "boolean" ? value : null;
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
	return {
		...base,
		name: key,
		display_name: display,
		required: false,
		default_rank: null,
	};
}

// The port-family member `key` names, described as its family's base is.
export function familyMember(
	description: ComponentTypeDescription,
	key: string,
): { field: FieldDescription; input: boolean } | undefined {
	for (const family of description.port_families) {
		const base = description.fields.find((field) => field.name === family.base);
		if (base !== undefined && new RegExp(family.pattern).test(key)) {
			const suffix = memberSuffix(family.name, key);
			return {
				field: {
					...memberField(base, key, suffix),
					references: family.references,
				},
				input: family.input && !base.is_output,
			};
		}
	}
	return undefined;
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

// Ranked inputs, then ranked outputs, each in rank order, then the rest as declared.
function inRankOrder(fields: readonly FieldDescription[]): FieldDescription[] {
	const group = (field: FieldDescription) =>
		field.default_rank === null ? 2 : field.is_output ? 1 : 0;
	return [...fields].sort(
		(a, b) =>
			group(a) - group(b) || (a.default_rank ?? 0) - (b.default_rank ?? 0),
	);
}

// The input fields a row may carry, ranked first, each port-family member a row or
// `series` holds (a name the family's published `pattern` matches) placed after its
// family's base, and with `outputs` the output fields and output family members too,
// except that an `_opt` output follows its input.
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
		inRankOrder(
			description.fields.filter((field) => outputs || !field.is_output),
		),
	).flatMap((field) => [field, ...(membersByBase.get(field.name) ?? [])]);
}

// PyPSA's unit-commitment inputs, which mean something only once a component is
// committable. A framework without a `committable` field never shows them this way.
const UNIT_COMMITMENT = new Set([
	"committable",
	"start_up_cost",
	"shut_down_cost",
	"stand_by_cost",
	"min_up_time",
	"min_down_time",
	"up_time_before",
	"down_time_before",
	"ramp_limit_up",
	"ramp_limit_down",
	"ramp_limit_start_up",
	"ramp_limit_shut_down",
]);

// Pass `series` where a series is the field's point, as in a solved grid; elsewhere
// a field only a series holds is left to the column chooser.
export function defaultColumns(
	fields: readonly FieldDescription[],
	rows: readonly ComponentBody[],
	series: TypeSeries = {},
): Set<string> {
	const committable = rows.some((row) => row.committable === true);
	return new Set(
		fields
			.filter(
				(field) =>
					field.default_rank !== null ||
					field.required === true ||
					series[field.name] !== undefined ||
					rows.some((row) => isSet(row, field.name)) ||
					(committable && UNIT_COMMITMENT.has(field.name)),
			)
			.map((field) => field.name),
	);
}
