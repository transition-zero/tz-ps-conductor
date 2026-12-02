import path from "node:path";
import { describe, expect, test } from "vitest";
import {
	findPackageRoot,
	type Notice,
	readLicenceTexts,
	renderNotices,
} from "./third-party-notices.ts";

const notice = (overrides: Partial<Notice>): Notice => ({
	name: "left-pad",
	version: "1.3.0",
	licence: "WTFPL",
	repository: null,
	texts: ["The licence text"],
	...overrides,
});

describe("renderNotices", () => {
	test("gives each package's licence text", () => {
		expect(renderNotices([notice({})])).toContain(
			"Name: left-pad\nVersion: 1.3.0\nLicence: WTFPL\n\nThe licence text",
		);
	});

	test("refuses a package with no licence file", () => {
		expect(() => renderNotices([notice({ texts: [] })])).toThrow(
			"No licence file found for left-pad",
		);
	});

	test("lists a package recorded without a licence file as unresolved", () => {
		const rendered = renderNotices([
			notice({ name: "react-remove-scroll-bar", texts: [] }),
		]);

		expect(rendered).toMatch(/Unresolved[\s\S]*Name: react-remove-scroll-bar/);
	});
});

describe("findPackageRoot", () => {
	test("finds the package folder above a nested package.json", () => {
		const id =
			"/repo/node_modules/.pnpm/ag-stack@36.3.0/node_modules/ag-stack/dist/package/main.esm.mjs";

		expect(findPackageRoot("ag-stack", [id])).toBe(
			"/repo/node_modules/.pnpm/ag-stack@36.3.0/node_modules/ag-stack",
		);
	});

	test("finds a scoped package on a Windows path", () => {
		const id = "C:\\repo\\node_modules\\@scope\\name\\dist\\index.js";

		expect(findPackageRoot("@scope/name", [id])).toBe(
			"C:/repo/node_modules/@scope/name",
		);
	});
});

test("reads the Figtree font's OFL text", () => {
	const font = path.join(
		import.meta.dirname,
		"..",
		"node_modules",
		"@fontsource-variable",
		"figtree",
	);

	expect(readLicenceTexts(font).join("\n")).toContain(
		"SIL OPEN FONT LICENSE Version 1.1",
	);
});
