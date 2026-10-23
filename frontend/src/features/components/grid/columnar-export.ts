import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import { familyMember, isSeriesCapable } from "./grid-fields";

/**
 * One columnar object: a value every component holds is written once, and any other
 * key is a list with a place for each name, `null` where a component leaves it unset.
 * The bodies themselves come back when a per-name list on a series-capable field would
 * be read as a series, which it is when there are as many names as timesteps.
 */
export function columnarBodies(
	bodies: readonly ComponentBody[],
	description: ComponentTypeDescription,
	timesteps: number,
): unknown[] {
	if (bodies.length === 0) {
		return [];
	}
	const keys = [...new Set(bodies.flatMap((body) => Object.keys(body)))];
	const columns: Record<string, unknown> = { name: bodies.map((b) => b.name) };
	const perName: string[] = [];
	for (const key of keys.filter((key) => key !== "name")) {
		const first = bodies[0]?.[key];
		const shared =
			!Array.isArray(first) &&
			bodies.every(
				(body) => JSON.stringify(body[key]) === JSON.stringify(first),
			);
		columns[key] = shared ? first : bodies.map((body) => body[key] ?? null);
		if (!shared) {
			perName.push(key);
		}
	}
	const seriesCapable = (key: string) => {
		const field =
			description.fields.find(({ name }) => name === key) ??
			familyMember(description, key)?.field;
		return field !== undefined && isSeriesCapable(field);
	};
	return bodies.length === timesteps && perName.some(seriesCapable)
		? [...bodies]
		: [columns];
}
