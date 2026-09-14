import { defineConfig } from "orval";
import { bundleSpec } from "./src/api/bundle-spec";

export default defineConfig({
	core: {
		input: {
			target: bundleSpec(
				"../contracts/openapi/core-api.yaml",
				"./components.gen.yaml",
			),
		},
		output: {
			target: "./src/api/generated",
			schemas: "./src/api/generated/model",
			mode: "tags-split",
			client: "react-query",
			httpClient: "fetch",
			mock: true,
			formatter: "biome",
			override: {
				mutator: {
					path: "./src/api/client.ts",
					name: "customFetch",
				},
				fetch: {
					includeHttpResponseReturnType: false,
				},
			},
		},
	},
});
