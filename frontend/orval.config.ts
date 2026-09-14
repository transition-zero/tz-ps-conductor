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
			formatter: "biome",
			override: {
				mutator: {
					path: "./src/sdk/client.ts",
					name: "customFetch",
				},
				fetch: {
					includeHttpResponseReturnType: false,
				},
			},
		},
	},
});
