import { defineConfig, defineTransformer } from "orval";

const notCalled = new Set([
	"update_component",
	"delete_network_version",
	"list_all_components",
	"get_component",
]);

const methods = [
	"get",
	"put",
	"post",
	"delete",
	"patch",
	"options",
	"head",
	"trace",
] as const;

// `input.filters` selects by tag or schema only, never by operation id.
const leaveOutNotCalled = defineTransformer((spec) => {
	const unseen = new Set(notCalled);
	for (const [path, item] of Object.entries(spec.paths ?? {})) {
		if (!item) continue;
		for (const method of methods) {
			const id = item[method]?.operationId;
			if (id !== undefined && unseen.delete(id)) delete item[method];
		}
		if (!methods.some((method) => item[method])) delete spec.paths?.[path];
	}
	if (unseen.size > 0) {
		throw new Error(`Not in the contract: ${[...unseen].join(", ")}`);
	}
	return spec;
});

export default defineConfig({
	core: {
		input: {
			target: "../contracts/openapi/core-api.yaml",
			override: { transformer: leaveOutNotCalled },
		},
		output: {
			target: "./src/sdk/generated",
			schemas: "./src/sdk/generated/model",
			mode: "tags-split",
			// Orval otherwise leaves behind every file it no longer generates, and the
			// drift check in CI only sees changed and untracked files.
			clean: true,
			client: "react-query",
			httpClient: "fetch",
			mock: true,
			// A name may contain `%` — the backend only refuses `/`, `?` and `#` — so
			// interpolating one raw makes it decode server-side as a different name.
			urlEncodeParameters: true,
			override: {
				mutator: {
					path: "./src/sdk/client.ts",
					name: "customFetch",
				},
				fetch: {
					includeHttpResponseReturnType: false,
				},
				query: {
					useSuspenseQuery: true,
				},
				// These change only on a redeploy, and a page load revalidates them
				// cheaply against the ETag the API answers.
				operations: {
					list_frameworks: { query: { options: { staleTime: Infinity } } },
					get_framework: { query: { options: { staleTime: Infinity } } },
					list_framework_component_types: {
						query: { options: { staleTime: Infinity } },
					},
					get_framework_component_type: {
						query: { options: { staleTime: Infinity } },
					},
					// Orval mocks an enum inside an array item's oneOf as a list of values,
					// which does not type-check as an ExtendedFloat.
					get_network_series: {
						mock: {
							properties: {
								series: {
									loads: { p_set: { demand: [1.5, "Infinity", "NaN"] } },
								},
							},
						},
					},
					get_network_series_item: {
						mock: { properties: { values: [1.5, "Infinity", "NaN"] } },
					},
					get_run_log: {
						query: { useInfinite: true, useInfiniteQueryParam: "after" },
					},
				},
			},
		},
	},
});
