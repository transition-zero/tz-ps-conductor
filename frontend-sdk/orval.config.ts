import { defineConfig } from "orval";

export default defineConfig({
	core: {
		input: {
			target: "../contracts/openapi/core-api.yaml",
		},
		output: {
			target: "./src/generated",
			schemas: "./src/generated/model",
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
					path: "./src/client.ts",
					name: "customFetch",
				},
				fetch: {
					includeHttpResponseReturnType: false,
				},
				// One function for both bodies of an operation would send JSON with no
				// Content-Type, so each body gets a function of its own, as
				// editComponentsWithJson and editComponentsWithFormData.
				splitByContentType: true,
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
						// A test field takes any value unless it sets its own list; a random
						// list turns its control into a dropdown.
						mock: { properties: { allowed_values: null } },
					},
					list_framework_view_presets: {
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
					// Split, Orval declares the mock of a `components` item once per
					// function under one name, which does not compile.
					edit_components: {
						mock: { properties: { components: [] } },
						formData: {
							mutator: {
								path: "./src/client.ts",
								name: "customEditComponentsFormData",
							},
						},
					},
					// Exactly one of code and refusal is null, which a mock of each field on
					// its own breaks.
					check_workflow: {
						mock: { data: { code: "# example", refusal: null } },
					},
					get_run_log: {
						query: { useInfinite: true, useInfiniteQueryParam: "after" },
					},
				},
			},
		},
	},
});
