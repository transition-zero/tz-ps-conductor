import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

/**
 * The distinct first path segments the API serves, as `/projects`, `/runs`, …
 *
 * The dev server proxies these to the backend. Reading them from the contract
 * rather than listing them keeps the proxy from silently missing an endpoint
 * added later.
 */
export function apiPathRoots(specPath: string): string[] {
	const spec = parse(readFileSync(resolve(specPath), "utf8")) as {
		paths?: Record<string, unknown>;
	};

	const roots = Object.keys(spec.paths ?? {})
		.map((path) => path.split("/")[1])
		.filter((segment): segment is string => Boolean(segment));

	return [...new Set(roots)].map((segment) => `/${segment}`);
}
