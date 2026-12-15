import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import license, { type Dependency } from "rollup-plugin-license";
import type { Plugin } from "vite";

const NOTICES_FILE = "THIRD_PARTY_NOTICES.txt";

// Fonts arrive through CSS, which the licence plugin does not scan.
const FONT_PACKAGES = ["@fontsource/figtree", "@fontsource-variable/figtree"];

const LICENCE_TEXTS = path.join(
	import.meta.dirname,
	"..",
	"..",
	"backend",
	"ci_scripts",
	"licence_texts",
);
const MIT_HOLDER = "<year> <copyright holders>";

/** A licence text `licence_texts/manifest.json` records for a package that ships none,
 * pinned to one version. */
export interface RecordedPackage {
	readonly version: string;
	readonly licence: string;
	readonly source: string;
	readonly copyright?: string;
	readonly file?: string;
}

export interface Notice {
	readonly name: string;
	readonly version: string;
	readonly licence: string;
	readonly repository: string | null;
	readonly texts: readonly string[];
}

const LICENCE_FILE = /^(licen[cs]e|copying|notice)/i;

export function readLicenceTexts(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true })
		.filter((entry) => entry.isFile() && LICENCE_FILE.test(entry.name))
		.map((entry) => entry.name)
		.sort()
		.map((name) => readFileSync(path.join(directory, name), "utf-8").trim());
}

/** The package folder a bundled module came from, when the plugin stopped at a nested
 * package.json inside it (AG Grid's `dist/package/`). */
export function findPackageRoot(
	name: string,
	moduleIds: Iterable<string>,
): string | undefined {
	const marker = `/node_modules/${name}/`;
	for (const id of moduleIds) {
		const normalised = id.replaceAll("\\", "/");
		const at = normalised.lastIndexOf(marker);
		if (at !== -1) {
			return normalised.slice(0, at + marker.length - 1);
		}
	}
	return undefined;
}

function repositoryUrl(
	repository: string | { url?: string } | null | undefined,
): string | null {
	return typeof repository === "string"
		? repository
		: (repository?.url ?? null);
}

function repositoryOf(dependency: Dependency): string | null {
	return repositoryUrl(dependency.repository) ?? dependency.homepage;
}

export function toNotice(
	dependency: Dependency,
	moduleIds: Iterable<string>,
): Notice {
	const name = dependency.name ?? "";
	const root = findPackageRoot(name, moduleIds);
	// The plugin keeps only the first licence file, so a dual-licensed package's second
	// text comes from the package folder.
	const texts = [dependency.licenseText, dependency.noticeText]
		.filter((text): text is string => text !== null)
		.map((text) => text.trim())
		.concat(root === undefined ? [] : readLicenceTexts(root));
	return {
		name,
		version: dependency.version ?? "",
		licence: dependency.license ?? "",
		repository: repositoryOf(dependency),
		texts: [...new Set(texts)],
	};
}

export function readFontNotice(nodeModules: string, name: string): Notice {
	const directory = path.join(nodeModules, name);
	const manifest = JSON.parse(
		readFileSync(path.join(directory, "package.json"), "utf-8"),
	);
	return {
		name,
		version: manifest.version,
		licence: manifest.license,
		repository: repositoryUrl(manifest.repository),
		texts: readLicenceTexts(directory),
	};
}

export function readRecordedPackages(
	directory = LICENCE_TEXTS,
): Record<string, RecordedPackage> {
	return JSON.parse(
		readFileSync(path.join(directory, "manifest.json"), "utf-8"),
	).packages;
}

export function readRecordedText(
	entry: RecordedPackage,
	directory = LICENCE_TEXTS,
): string {
	const file = entry.file ?? `${entry.licence}.txt`;
	const text = readFileSync(path.join(directory, file), "utf-8").trim();
	return entry.copyright === undefined
		? text
		: text.replace(MIT_HOLDER, entry.copyright);
}

/** A notice without a licence file takes the text recorded for its exact version. */
export function withRecordedText(
	notice: Notice,
	recorded: Record<string, RecordedPackage>,
	directory = LICENCE_TEXTS,
): Notice {
	const entry = recorded[notice.name];
	if (
		notice.texts.length > 0 ||
		entry === undefined ||
		entry.version !== notice.version
	) {
		return notice;
	}
	const label = `[${entry.licence}, recorded from ${entry.source}]`;
	return {
		...notice,
		texts: [`${label}\n${readRecordedText(entry, directory)}`],
	};
}

function renderNotice(notice: Notice): string {
	return [
		`Name: ${notice.name}`,
		`Version: ${notice.version}`,
		`Licence: ${notice.licence}`,
		...(notice.repository === null ? [] : [`Repository: ${notice.repository}`]),
		...notice.texts.map((text) => `\n${text}`),
	].join("\n");
}

export function renderNotices(notices: readonly Notice[]): string {
	const missing = notices.filter((notice) => notice.texts.length === 0);
	if (missing.length > 0) {
		const names = missing
			.map((notice) => `${notice.name} ${notice.version}`)
			.join(", ");
		throw new Error(
			`No licence file found for ${names}. Record a licence text for that version in backend/ci_scripts/licence_texts/manifest.json, with its source.`,
		);
	}
	const sorted = [...notices].sort((a, b) => a.name.localeCompare(b.name));
	const sections = [
		"Third-party notices for the Conductor web interface\n\nThe web interface bundles the npm packages and fonts below, each with the licence files it ships.",
		...sorted.map(renderNotice),
	];
	return `${sections.join("\n\n---\n\n")}\n`;
}

/** Writes `fileName` into the build output, and fails the build on a bundled package
 * without a licence file or a recorded licence text. */
export function thirdPartyNotices(fileName = NOTICES_FILE): Plugin[] {
	const nodeModules = path.join(import.meta.dirname, "..", "node_modules");
	const moduleIds = new Set<string>();
	let notices: Notice[] = [];
	const plugin = license({
		thirdParty: {
			output: (dependencies) => {
				const found = dependencies.map((dependency) =>
					toNotice(dependency, moduleIds),
				);
				const fonts = FONT_PACKAGES.filter(
					(name) => !found.some((notice) => notice.name === name),
				).map((name) => readFontNotice(nodeModules, name));
				notices = [...found, ...fonts];
			},
		},
	});
	return [
		// Typed against Rollup's plugin context; Vite runs Rollup plugins on Rolldown.
		{ ...(plugin as unknown as Plugin), apply: "build" },
		{
			name: "third-party-notices",
			apply: "build",
			renderChunk(_, chunk) {
				for (const id of Object.keys(chunk.modules)) {
					moduleIds.add(id);
				}
				return null;
			},
			// Runs after the licence plugin's own generateBundle, which fills `notices`.
			generateBundle() {
				this.emitFile({
					type: "asset",
					fileName,
					source: renderNotices(
						notices.map((notice) =>
							withRecordedText(notice, readRecordedPackages()),
						),
					),
				});
			},
		},
	];
}
