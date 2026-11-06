import { defineConfig } from "@lingui/cli";

export default defineConfig({
	sourceLocale: "en-GB",
	locales: ["en-GB"],
	catalogs: [
		{
			path: "<rootDir>/src/locales/{locale}/messages",
			include: ["src"],
		},
	],
});
