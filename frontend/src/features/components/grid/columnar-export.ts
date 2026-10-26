import type { ComponentBody } from "#/sdk/generated/model/componentBody";

/** One columnar object for the bodies, which the import reads back as all unchanged. */
export function columnarBodies(bodies: readonly ComponentBody[]): unknown {
	if (bodies.length === 0) {
		return [];
	}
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
