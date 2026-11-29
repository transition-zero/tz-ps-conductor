import { defineConfig } from "@lingui/cli";
import { formatter } from "@lingui/format-po";

export default defineConfig({
	sourceLocale: "en-GB",
	locales: ["en-GB"],
	catalogs: [
		{
			path: "<rootDir>/src/locales/{locale}/messages",
			include: ["src"],
		},
	],
	// Line numbers would make the catalogue stale whenever code above a string moves.
	format: formatter({ lineNumbers: false }),
});
