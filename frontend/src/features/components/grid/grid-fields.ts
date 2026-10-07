import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";

// attribute -> component name -> number of timesteps
export type TypeSeries = Readonly<
	Record<string, Readonly<Record<string, number>>>
>;

export function isSet(row: ComponentBody, key: string): boolean {
	const value = row[key];
	return value !== undefined && value !== null;
}

function memberNumber(familyName: string, key: string): number | undefined {
	const match = new RegExp(`^${familyName}([2-9]|[1-9]\\d+)$`).exec(key);
	return match === null ? undefined : Number(match[1]);
}

function memberField(
	base: FieldDescription,
	key: string,
	port: number,
): FieldDescription {
	const display = /\d+$/.test(base.display_name)
		? base.display_name.replace(/\d+$/, String(port))
		: `${base.display_name} ${port}`;
	return { ...base, name: key, display_name: display, required: false };
}

// The input fields a row may carry, in declared order, each port-family member a
// row sets placed after its family's base.
export function gridFields(
	description: ComponentTypeDescription,
	rows: readonly ComponentBody[],
): FieldDescription[] {
	const keys = new Set(rows.flatMap((row) => Object.keys(row)));
	const membersByBase = new Map<string, FieldDescription[]>();
	for (const family of description.port_families) {
		const base = description.fields.find((field) => field.name === family.base);
		if (!family.input || base === undefined) {
			continue;
		}
		const members = [...keys]
			.map((key) => ({ key, port: memberNumber(family.name, key) }))
			.filter(
				(member): member is { key: string; port: number } =>
					member.port !== undefined,
			)
			.sort((a, b) => a.port - b.port)
			.map(({ key, port }) => ({
				...memberField(base, key, port),
				references: family.references,
			}));
		membersByBase.set(family.base, members);
	}
	return description.fields
		.filter((field) => !field.is_output)
		.flatMap((field) => [field, ...(membersByBase.get(field.name) ?? [])]);
}

export function defaultColumns(
	fields: readonly FieldDescription[],
	rows: readonly ComponentBody[],
	series: TypeSeries,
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
