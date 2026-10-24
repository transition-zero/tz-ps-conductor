import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import { familyMember, isSeriesCapable } from "./grid-fields";

/**
 * Columnar objects for the bodies, which the import reads back as all unchanged. The import
 * refuses a flat per-name list on a series-capable field, so components whose value on
 * one differs from the commonest are written as objects of their own, and the rest share
 * one columnar object.
 */
export function columnarBodies(
	bodies: readonly ComponentBody[],
	description: ComponentTypeDescription,
): unknown[] {
	if (bodies.length === 0) {
		return [];
	}
	const seriesCapable = (key: string) => {
		const field =
			description.fields.find(({ name }) => name === key) ??
			familyMember(description, key)?.field;
		return field !== undefined && isSeriesCapable(field);
	};
	const differing = [
		...new Set(bodies.flatMap((body) => Object.keys(body))),
	].filter(
		(key) =>
			key !== "name" &&
			seriesCapable(key) &&
			new Set(bodies.map((body) => JSON.stringify(body[key]))).size > 1,
	);
	const commonest = new Map(
		differing.map((key) => {
			const counts = new Map<string | undefined, number>();
			for (const body of bodies) {
				const value = JSON.stringify(body[key]);
				counts.set(value, (counts.get(value) ?? 0) + 1);
			}
			const [value] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
			return [key, value] as const;
		}),
	);
	const together = bodies.filter((body) =>
		differing.every((key) => JSON.stringify(body[key]) === commonest.get(key)),
	);
	const shared = new Set(together);
	const alone = bodies.filter((body) => !shared.has(body));
	return [...(together.length > 0 ? [columnar(together)] : []), ...alone];
}

function columnar(bodies: readonly ComponentBody[]): Record<string, unknown> {
	const keys = [...new Set(bodies.flatMap((body) => Object.keys(body)))];
	const columns: Record<string, unknown> = { name: bodies.map((b) => b.name) };
	for (const key of keys.filter((key) => key !== "name")) {
		const first = bodies[0]?.[key];
		const shared =
			!Array.isArray(first) &&
			bodies.every(
				(body) => JSON.stringify(body[key]) === JSON.stringify(first),
			);
		columns[key] = shared ? first : bodies.map((body) => body[key] ?? null);
	}
	return columns;
}
