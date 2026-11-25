import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { FieldReference } from "@tz-ps-conductor/sdk/generated/model/fieldReference";
import { ParameterGroup } from "@tz-ps-conductor/sdk/generated/model/parameterGroup";
import type { PortFamily } from "@tz-ps-conductor/sdk/generated/model/portFamily";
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

export const isBool = (field: FieldDescription) =>
	field.value_type === "bool" && field.references === null;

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
		// The base's text names the base's port, as `bus1`'s calls it the first bus.
		description: undefined,
		required: false,
		default_rank: null,
	};
}

// The name the backend gave field `key` before fields were named by hand: the key
// title-cased as Python's `str.title()` does it.
function legacyDisplayName(key: string): string {
	return key
		.replaceAll("_", " ")
		.toLowerCase()
		.replace(
			/(^|[^a-z])([a-z])/g,
			(_, before: string, letter: string) => before + letter.toUpperCase(),
		);
}

/**
 * The key whose legacy display name `text` is, so an import or a paste still accepts a
 * table headed that way. Only a field or a port's key may be looked up by it: `Name` or
 * `Component Type` is a column of a file's own, not a legacy name.
 */
export function legacyKey(text: string): string | undefined {
	const key = text.toLowerCase().replaceAll(" ", "_");
	return legacyDisplayName(key) === text ? key : undefined;
}

// The port number `text` names when `name` is a base's display name: the name with the
// number in place of a trailing one, else after a space, as `memberField` names a member.
function portIn(name: string, text: string): string | undefined {
	const stem = /\d$/.test(name) ? name.replace(/\d+$/, "") : `${name} `;
	const port = text.startsWith(stem) ? text.slice(stem.length) : "";
	return isPortNumber(port) ? port : undefined;
}

/**
 * The port number of the member of `family` whose legacy display name `text` is, as
 * `memberField` would name it from the base's legacy name (`Bus2` for `Bus1`,
 * `Cyclic Delay 2` for `Cyclic Delay`).
 */
export function legacyPort(
	family: PortFamily,
	text: string,
): string | undefined {
	return portIn(legacyDisplayName(family.base), text);
}

/**
 * The port number of the member whose display name `text` is, as `memberField` names it
 * from `base`'s display name, whether or not a row holds that member.
 */
export function displayedPort(
	base: FieldDescription,
	text: string,
): string | undefined {
	return portIn(base.display_name, text);
}

// The port-family member `key` names, described as its family's base is.
export function familyMember(
	description: Pick<ComponentTypeDescription, "fields" | "port_families">,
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

// Ranked inputs, then ranked outputs, each in rank order, then a committable type's
// unit commitment outputs, then the rest as declared.
function inRankOrder(
	fields: readonly FieldDescription[],
	committable: boolean,
): FieldDescription[] {
	const group = (field: FieldDescription) =>
		field.default_rank !== null
			? field.is_output
				? 1
				: 0
			: committable &&
					field.is_output &&
					field.group === ParameterGroup.unit_commitment
				? 2
				: 3;
	return [...fields].sort(
		(a, b) =>
			group(a) - group(b) || (a.default_rank ?? 0) - (b.default_rank ?? 0),
	);
}

// An unranked output follows its paired input when that input is unranked too, so the
// ranked outputs stay ahead of every unranked one.
function afterItsInput(
	fields: readonly FieldDescription[],
): FieldDescription[] {
	const byName = new Map(fields.map((field) => [field.name, field]));
	const paired = (field: FieldDescription) =>
		field.default_rank === null &&
		field.paired_input !== null &&
		byName.get(field.paired_input)?.default_rank === null;
	return fields
		.filter((field) => !paired(field))
		.flatMap((field) => [
			field,
			...fields.filter(
				(each) => paired(each) && each.paired_input === field.name,
			),
		]);
}

// The input fields a row may carry, ranked first, each port-family member a row or
// `series` holds (a name the family's published `pattern` matches) placed after its
// family's base, and with `outputs` the output fields and output family members too;
// `extraKeys` are further names a member may be found among, such as an output's.
export function gridFields(
	description: ComponentTypeDescription,
	rows: readonly ComponentBody[],
	{
		outputs = false,
		series = NO_SERIES,
		extraKeys = [],
	}: {
		outputs?: boolean;
		series?: TypeSeries;
		extraKeys?: Iterable<string>;
	} = {},
): FieldDescription[] {
	const keys = new Set([
		...rows.flatMap((row) => Object.keys(row)),
		...Object.keys(series),
		...extraKeys,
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
	return afterItsInput(
		inRankOrder(
			description.fields.filter((field) => outputs || !field.is_output),
			rows.some((row) => row.committable === true),
		),
	).flatMap((field) => [field, ...(membersByBase.get(field.name) ?? [])]);
}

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
					(committable &&
						!field.is_output &&
						field.group === ParameterGroup.unit_commitment),
			)
			.map((field) => field.name),
	);
}

const EVENT_COSTS = [
	{ output: "start_up", cost: "start_up_cost", words: "start-up" },
	{ output: "shut_down", cost: "shut_down_cost", words: "shut-down" },
];

// A start-up or shut-down output reads 1 where nothing is charged for it, as the
// solver is then free to set it. A column header covers every row, so the note shows
// only when every row's cost is 0. A cost held as a series is not in a body, so a type
// with one for the cost gets no note.
export function zeroCostNotes(
	fields: readonly FieldDescription[],
	rows: readonly ComponentBody[],
	series: TypeSeries = NO_SERIES,
): Record<string, string> {
	const notes: Record<string, string> = {};
	for (const { output, cost, words } of EVENT_COSTS) {
		const costField = fields.find((field) => field.name === cost);
		if (
			costField !== undefined &&
			Object.keys(series[cost] ?? {}).length === 0 &&
			rows.length > 0 &&
			rows.every(
				(row) => (isSet(row, cost) ? row[cost] : costField.default) === 0,
			)
		) {
			notes[output] = `Not events: the ${words} cost is 0.`;
		}
	}
	return notes;
}

export function defaultOutputs(
	fields: readonly FieldDescription[],
	rows: readonly ComponentBody[],
): string[] {
	const committable = rows.some((row) => row.committable === true);
	return fields
		.filter(
			(field) =>
				field.is_output &&
				(field.default_rank !== null ||
					(committable && field.group === ParameterGroup.unit_commitment)),
		)
		.map((field) => field.name);
}

// `fields` in the order the server lists the type's attributes, which is by group with
// each output after its input. A family member follows its base.
export function inDeclaredOrder(
	description: ComponentTypeDescription,
	fields: readonly FieldDescription[],
): FieldDescription[] {
	const patterns = description.port_families.map((family) => ({
		pattern: new RegExp(family.pattern),
		base: family.base,
	}));
	const place = (field: FieldDescription) => {
		const named = description.fields.findIndex(
			(each) => each.name === field.name,
		);
		if (named >= 0) {
			return named;
		}
		const family = patterns.find((each) => each.pattern.test(field.name));
		return description.fields.findIndex((each) => each.name === family?.base);
	};
	return fields
		.map((field) => ({ field, position: place(field) }))
		.sort((a, b) => a.position - b.position)
		.map(({ field }) => field);
}
