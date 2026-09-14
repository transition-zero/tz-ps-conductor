import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { OpenApiDocument } from "orval";
import { parse } from "yaml";

/**
 * Inline an external `$ref` document into the main spec's `components.schemas`.
 *
 * Orval's own external-ref support mis-rewrites root-level refs (`#/Foo`) inside
 * the external document, emitting a doubled `#/x-ext/<hash>/x-ext/<hash>/Foo`
 * that then fails validation. Bundling ourselves sidesteps that and keeps the
 * schema names, which `externalRefs.strategy` would otherwise mangle.
 */
export function bundleSpec(specPath: string, externalRef: string) {
	const absolute = resolve(specPath);
	const main = parse(readFileSync(absolute, "utf8")) as OpenApiDocument;
	const external = parse(
		readFileSync(resolve(dirname(absolute), externalRef), "utf8"),
	) as Record<string, unknown>;

	const prefix = `${externalRef}#/`;
	const toComponentRef = (ref: string) => `#/components/schemas/${ref}`;

	const rewrite = <T>(node: T, isExternal: boolean): T => {
		if (Array.isArray(node)) {
			return node.map((item) => rewrite(item, isExternal)) as T;
		}
		if (node === null || typeof node !== "object") {
			return node;
		}

		const out: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(node)) {
			if (key === "$ref" && typeof value === "string") {
				if (value.startsWith(prefix)) {
					out.$ref = toComponentRef(value.slice(prefix.length));
					continue;
				}
				if (isExternal && value.startsWith("#/")) {
					out.$ref = toComponentRef(value.slice(2));
					continue;
				}
			}
			out[key] = rewrite(value, isExternal);
		}
		return out as T;
	};

	const bundled = rewrite(main, false);
	// `x-`-prefixed root keys are spec extensions (e.g. x-content-hash), not schemas.
	const externalSchemas = Object.fromEntries(
		Object.entries(rewrite(external, true)).filter(
			([key]) => !key.startsWith("x-"),
		),
	) as NonNullable<OpenApiDocument["components"]>["schemas"];

	bundled.components ??= {};
	bundled.components.schemas = {
		...externalSchemas,
		...bundled.components.schemas,
	};

	return bundled;
}
