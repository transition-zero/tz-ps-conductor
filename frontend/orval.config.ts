import { defineConfig } from "orval";
import { bundleSpec } from "./src/sdk/bundle-spec";

export default defineConfig({
	core: {
		input: {
			target: bundleSpec(
				"../contracts/openapi/core-api.yaml",
				"./components.gen.yaml",
			),
		},
		output: {
			target: "./src/sdk/generated",
			schemas: "./src/sdk/generated/model",
			mode: "tags-split",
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
				},
			},
		},
	},
});
