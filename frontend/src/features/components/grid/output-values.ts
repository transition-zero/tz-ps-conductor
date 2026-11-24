import type { ComponentOutputs } from "@tz-ps-conductor/sdk/generated/model/componentOutputs";

// The outputs by component then attribute, and the lengths of the longer ones by
// attribute then component, leaving out the components in `skip`.
export function outputsBeside(
	outputs: ComponentOutputs | undefined,
	skip: ReadonlySet<string>,
) {
	const values: Record<string, Record<string, number>> = {};
	for (const [name, held] of Object.entries(outputs?.values ?? {})) {
		if (!skip.has(name)) {
			values[name] = held;
		}
	}
	const series: Record<string, Record<string, number>> = {};
	for (const [name, held] of Object.entries(outputs?.series ?? {})) {
		if (!skip.has(name)) {
			for (const [attribute, length] of Object.entries(held)) {
				series[attribute] = { ...series[attribute], [name]: length };
			}
		}
	}
	return { values, series };
}

export function outputKeysOf(outputs: ComponentOutputs | undefined): string[] {
	return [
		...Object.values(outputs?.values ?? {}).flatMap(Object.keys),
		...Object.values(outputs?.series ?? {}).flatMap(Object.keys),
	];
}
