import { HttpResponse, http } from "msw";
import componentTypes from "@/test/demo/registry/component-types.json";
import vocabulary from "@/test/demo/registry/constraint-vocabulary.json";
import measures from "@/test/demo/registry/measures.json";
import buses from "@/test/demo/registry/type-buses.json";
import carriers from "@/test/demo/registry/type-carriers.json";
import generators from "@/test/demo/registry/type-generators.json";
import lines from "@/test/demo/registry/type-lines.json";
import links from "@/test/demo/registry/type-links.json";
import loads from "@/test/demo/registry/type-loads.json";
import storageUnits from "@/test/demo/registry/type-storage_units.json";
import stores from "@/test/demo/registry/type-stores.json";

// PyPSA's registry as a real server answers it, saved from one, so the expression
// editor completes component types, attributes and measures in the demo.
const TYPES: Record<string, unknown> = {
	buses,
	carriers,
	generators,
	lines,
	links,
	loads,
	storage_units: storageUnits,
	stores,
};

export function buildRegistryHandlers() {
	return [
		http.get("*/frameworks/:framework/component-types", () =>
			HttpResponse.json(componentTypes),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) => {
			const held = TYPES[String(params.type)];
			return held === undefined
				? HttpResponse.json(
						{
							type: "/problems/unknown-component-type",
							title: "Unknown type",
							status: 404,
						},
						{ status: 404 },
					)
				: HttpResponse.json(held);
		}),
		http.get("*/frameworks/:framework/measures", () =>
			HttpResponse.json(measures),
		),
		http.get("*/frameworks/:framework/constraint-vocabulary", () =>
			HttpResponse.json(vocabulary),
		),
	];
}
