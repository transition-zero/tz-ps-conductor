import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Dependency } from "rollup-plugin-license";
import { describe, expect, test } from "vitest";
import {
	findPackageRoot,
	type Notice,
	readFontNotice,
	readLicenceTexts,
	readRecordedPackages,
	renderNotices,
	toNotice,
	withRecordedText,
} from "./third-party-notices.ts";

const packageWith = (
	manifest: object,
	files: Record<string, string>,
): string => {
	const nodeModules = mkdtempSync(path.join(tmpdir(), "notices-"));
	const directory = path.join(nodeModules, "font");
	mkdirSync(directory);
	writeFileSync(path.join(directory, "package.json"), JSON.stringify(manifest));
	for (const [name, text] of Object.entries(files)) {
		writeFileSync(path.join(directory, name), text);
	}
	return nodeModules;
};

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
});

describe("withRecordedText", () => {
	const recorded = readRecordedPackages();

	test("gives a package without a licence file the text recorded for its version", () => {
		const given = withRecordedText(
			notice({ name: "react-remove-scroll-bar", version: "2.3.8", texts: [] }),
			recorded,
		);

		expect(given.texts[0]).toMatch(
			/^\[MIT, recorded from package\.json of react-remove-scroll-bar 2\.3\.8[^\n]*\]\nMIT License\n\nCopyright \(c\) Anton Korzunov <thekashey@gmail\.com>\n/,
		);
	});

	test("leaves a package whose version has no recorded text without one", () => {
		const given = withRecordedText(
			notice({ name: "react-remove-scroll-bar", version: "2.4.0", texts: [] }),
			recorded,
		);

		expect(() => renderNotices([given])).toThrow(
			"No licence file found for react-remove-scroll-bar 2.4.0",
		);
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

test("skips a licence-named directory", () => {
	const nodeModules = packageWith({}, { LICENSE: "MIT text" });
	mkdirSync(path.join(nodeModules, "font", "LICENSES"));

	expect(readLicenceTexts(path.join(nodeModules, "font"))).toEqual([
		"MIT text",
	]);
});

test("keeps every licence file of a dual-licensed package once", () => {
	const root = path.join(
		mkdtempSync(path.join(tmpdir(), "notices-")),
		"node_modules",
		"dual",
	);
	mkdirSync(root, { recursive: true });
	writeFileSync(path.join(root, "LICENSE-APACHE"), "Apache text");
	writeFileSync(path.join(root, "LICENSE-MIT"), "MIT text");
	const dependency = {
		name: "dual",
		licenseText: "Apache text\n",
		noticeText: null,
	} as Dependency;

	const notice = toNotice(dependency, [path.join(root, "index.js")]);

	expect(notice.texts).toEqual(["Apache text", "MIT text"]);
});

describe("readFontNotice", () => {
	test.each([
		["a string", "https://example.com/font.git"],
		["an object", { url: "https://example.com/font.git" }],
	])("reads a repository given as %s", (_, repository) => {
		const nodeModules = packageWith(
			{ version: "1.0.0", license: "OFL-1.1", repository },
			{ LICENSE: "OFL text" },
		);

		expect(readFontNotice(nodeModules, "font").repository).toBe(
			"https://example.com/font.git",
		);
	});
});
