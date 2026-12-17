import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";

const LICENCE_TEXTS = path.join(
	import.meta.dirname,
	"..",
	"..",
	"backend",
	"ci_scripts",
	"licence_texts",
);
const NOTICES_FILE = "THIRD_PARTY_NOTICES.txt";
const LICENCE_FILE = /^(licen[cs]e|copying|notice)/i;
const PACKAGE_JSON = /^(.*\/)?node_modules\/(@[^/]+\/)?[^/]+\/package\.json$/;
const MIT_HOLDER = "<year> <copyright holders>";
const SPDX_OPERATOR = new Set(["AND", "OR", "WITH"]);
const RULE = "=".repeat(79);

type Platform = "darwin" | "win32" | "linux";
type FilesByPlatform = Partial<Record<Platform, string[]>>;

interface RecordedPackage {
	readonly version: string;
	readonly licence: string;
	readonly source: string;
	readonly copyright?: string;
	readonly file?: string;
}

interface Component {
	readonly name: string;
	readonly version: string;
	readonly licence: string;
	readonly copyright: string;
	readonly source: string;
}

interface NativeComponent extends Component {
	readonly files: FilesByPlatform;
}

type Included = Omit<Component, "version" | "copyright">;

interface DuckdbExtension extends Omit<Component, "version"> {
	readonly duckdb: string;
	readonly includes: readonly Included[];
}

interface AppImageComponent extends Component {
	readonly files: readonly string[];
	readonly includes?: readonly Included[];
}

export interface Manifest {
	readonly packages: Record<string, RecordedPackage>;
	readonly electron: {
		readonly version: string;
		readonly files: FilesByPlatform;
	};
	readonly native: readonly NativeComponent[];
	readonly unresolved: FilesByPlatform;
	readonly appimage: {
		readonly electron_builder: string;
		readonly components: readonly AppImageComponent[];
	};
	readonly duckdb_extensions: Record<string, DuckdbExtension>;
}

export function readManifest(directory = LICENCE_TEXTS): Manifest {
	return JSON.parse(
		readFileSync(path.join(directory, "manifest.json"), "utf-8"),
	) as Manifest;
}

interface AsarEntry {
	readonly files?: Record<string, AsarEntry>;
	readonly offset?: string;
	readonly size?: number;
	readonly unpacked?: boolean;
}

/** The files of an asar archive by their path inside it. The archive starts with two
 * 32-bit sizes, then a pickled JSON index whose offsets count from the index's end. */
export function readAsar(archive: string): Map<string, Buffer> {
	const descriptor = openSync(archive, "r");
	try {
		const sizes = Buffer.alloc(8);
		readSync(descriptor, sizes, 0, 8, 0);
		const headerSize = sizes.readUInt32LE(4);
		const header = Buffer.alloc(headerSize);
		readSync(descriptor, header, 0, headerSize, 8);
		const index = JSON.parse(
			header.toString("utf-8", 8, 8 + header.readUInt32LE(4)),
		) as AsarEntry;
		const files = new Map<string, Buffer>();
		const walk = (entry: AsarEntry, prefix: string): void => {
			for (const [name, child] of Object.entries(entry.files ?? {})) {
				const at = prefix === "" ? name : `${prefix}/${name}`;
				if (child.files !== undefined) {
					walk(child, at);
				} else if (child.unpacked) {
					files.set(at, readFileSync(path.join(`${archive}.unpacked`, at)));
				} else if (child.offset !== undefined && child.size !== undefined) {
					const content = Buffer.alloc(child.size);
					readSync(
						descriptor,
						content,
						0,
						child.size,
						8 + headerSize + Number(child.offset),
					);
					files.set(at, content);
				}
			}
		};
		walk(index, "");
		return files;
	} finally {
		closeSync(descriptor);
	}
}

export interface NodePackage {
	readonly name: string;
	readonly version: string;
	readonly licence: string;
	readonly texts: readonly [string, string][];
}

export function listNodePackages(files: Map<string, Buffer>): NodePackage[] {
	const packages = new Map<string, NodePackage>();
	for (const [file, content] of files) {
		if (!PACKAGE_JSON.test(file)) {
			continue;
		}
		const manifest = JSON.parse(content.toString("utf-8"));
		const key = `${manifest.name}@${manifest.version}`;
		if (packages.has(key)) {
			continue;
		}
		const folder = path.posix.dirname(file);
		const texts = [...files]
			.filter(
				([other]) =>
					path.posix.dirname(other) === folder &&
					LICENCE_FILE.test(path.posix.basename(other)),
			)
			.map(([other, text]): [string, string] => [
				path.posix.basename(other),
				text.toString("utf-8").trim(),
			])
			.sort(([a], [b]) => a.localeCompare(b));
		packages.set(key, {
			name: manifest.name,
			version: manifest.version,
			licence: manifest.license ?? "not declared",
			texts,
		});
	}
	return [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function readLicenceText(
	licence: string,
	directory = LICENCE_TEXTS,
): string {
	return readFileSync(path.join(directory, `${licence}.txt`), "utf-8").trim();
}

function readRecordedText(entry: RecordedPackage, directory: string): string {
	if (entry.file !== undefined) {
		return readFileSync(path.join(directory, entry.file), "utf-8").trim();
	}
	return readLicenceText(entry.licence, directory).replace(
		MIT_HOLDER,
		entry.copyright ?? "",
	);
}

export function listLicenceIds(expression: string): string[] {
	return (expression.match(/[A-Za-z0-9.+_-]+/g) ?? []).filter(
		(token) => !SPDX_OPERATOR.has(token),
	);
}

function matchesAny(file: string, patterns: readonly string[] = []): boolean {
	return patterns.some((pattern) =>
		new RegExp(
			`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
		).test(file),
	);
}

/** The DuckDB version and the extension version, from the eight 32-byte fields DuckDB
 * writes before an extension's 256-byte signature. */
export function readExtensionVersions(file: string): {
	duckdb: string;
	extension: string;
} {
	const content = readFileSync(file);
	const footer = content.subarray(content.length - 512, content.length - 256);
	const field = (index: number): string =>
		footer
			.subarray(index * 32, (index + 1) * 32)
			.toString("latin1")
			.replace(/\0+$/, "");
	return { extension: field(4), duckdb: field(5) };
}

function listFiles(directory: string, pattern: RegExp): string[] {
	if (!existsSync(directory)) {
		return [];
	}
	return readdirSync(directory, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && pattern.test(entry.name))
		.map((entry) => path.join(entry.parentPath, entry.name))
		.sort();
}

export interface AppLayout {
	readonly platform: Platform;
	/** The folder that holds app.asar and payload/. */
	readonly resources: string;
	/** The native files beside Electron, by name. */
	readonly nativeFiles: readonly string[];
	readonly electronVersion: string;
	readonly hasAppImage: boolean;
}

function heading(title: string): string {
	return `${RULE}\n${title}\n${RULE}`;
}

function renderIncluded(includes: readonly Included[]): string[] {
	if (includes.length === 0) {
		return [];
	}
	return [
		"It includes:",
		...includes.map(
			(part) => `  ${part.name}: ${part.licence} (${part.source})`,
		),
	];
}

function renderComponent(component: Component, extra: string[] = []): string {
	return [
		`--- ${component.name} ${component.version} ---`,
		`Licence: ${component.licence}`,
		`Copyright (c) ${component.copyright}`,
		`Source: ${component.source}`,
		...extra,
	].join("\n");
}

/** The desktop app's notices. Throws on a Node package or a native file that has
 * neither a licence file nor an entry in the manifest. */
export function buildNotices(
	layout: AppLayout,
	manifest: Manifest,
	directory = LICENCE_TEXTS,
): string {
	const problems: string[] = [];
	const texts = new Set<string>();
	const unresolved: string[] = [];

	if (layout.electronVersion !== manifest.electron.version) {
		problems.push(
			`Electron ${layout.electronVersion} is not the ${manifest.electron.version} the manifest records`,
		);
	}

	const packages = listNodePackages(
		readAsar(path.join(layout.resources, "app.asar")),
	).map((found) => {
		if (found.texts.length > 0) {
			return found;
		}
		const entry = manifest.packages[found.name];
		if (entry === undefined || entry.version !== found.version) {
			problems.push(
				`${found.name} ${found.version} ships no licence file and the manifest records no text for that version`,
			);
			return found;
		}
		const label = `${entry.licence}, recorded from ${entry.source}`;
		return {
			...found,
			texts: [[label, readRecordedText(entry, directory)]] as [
				string,
				string,
			][],
		};
	});

	const electronFiles: string[] = [];
	const native = new Map<NativeComponent, string[]>();
	for (const file of layout.nativeFiles) {
		if (matchesAny(file, manifest.electron.files[layout.platform])) {
			electronFiles.push(file);
			continue;
		}
		const component = manifest.native.find((candidate) =>
			matchesAny(file, candidate.files[layout.platform]),
		);
		if (component !== undefined) {
			native.set(component, [...(native.get(component) ?? []), file]);
		} else if (matchesAny(file, manifest.unresolved[layout.platform])) {
			unresolved.push(file);
		} else {
			problems.push(`${file} has no entry in the manifest`);
		}
	}
	const extensions = listFiles(
		path.join(layout.resources, "payload", "python", "duckdb-extensions"),
		/\.duckdb_extension$/,
	).map((file) => {
		const versions = readExtensionVersions(file);
		const entry = manifest.duckdb_extensions[versions.extension];
		if (entry === undefined || entry.duckdb !== versions.duckdb) {
			problems.push(
				`${path.basename(file)} ${versions.extension} for DuckDB ${versions.duckdb} has no entry in the manifest`,
			);
		}
		return { file, versions, entry };
	});

	if (problems.length > 0) {
		throw new Error(
			`Third-party notices: ${problems.join("; ")}. Record each in backend/ci_scripts/licence_texts/manifest.json.`,
		);
	}

	const where =
		layout.platform === "darwin"
			? "in Contents/Resources"
			: "in the app's install folder";
	const sections = [
		"Third-party notices for the Conductor desktop app\n\n" +
			"This file covers Electron, the Node packages inside app.asar, the other native\n" +
			"files beside Electron, the files an AppImage adds, and DuckDB's postgres\n" +
			"extension when the app holds it.\n" +
			"The Python environment and the web interface have their own notices in\n" +
			"payload/THIRD_PARTY_NOTICES.txt, beside this file.",
		heading(`Electron ${layout.electronVersion}`),
		`Electron's licence is LICENSE.electron.txt, and the licences of Chromium and the\n` +
			`libraries it includes are in LICENSES.chromium.html, both ${where}.\n` +
			`They cover these files: ${electronFiles.join(", ")}.`,
		heading(`Node packages (${packages.length})`),
		packages
			.map((found) =>
				[
					`--- ${found.name} ${found.version} ---`,
					`Licence: ${found.licence}`,
					...found.texts.map(([name, text]) => `\n[${name}]\n${text}`),
				].join("\n"),
			)
			.join("\n\n"),
	];
	if (native.size > 0) {
		sections.push(
			heading("Native files"),
			[...native]
				.map(([component, files]) => {
					for (const id of listLicenceIds(component.licence)) {
						texts.add(id);
					}
					return renderComponent(component, [`Files: ${files.join(", ")}`]);
				})
				.join("\n\n"),
		);
	}
	if (layout.hasAppImage) {
		sections.push(
			heading("AppImage files"),
			"electron-builder adds these files to the AppImage, outside the app's install folder.",
			manifest.appimage.components
				.map((component) => {
					for (const id of [component, ...(component.includes ?? [])].flatMap(
						(part) => listLicenceIds(part.licence),
					)) {
						texts.add(id);
					}
					return renderComponent(component, [
						`Files: ${component.files.join(", ")}`,
						...renderIncluded(component.includes ?? []),
					]);
				})
				.join("\n\n"),
		);
	}
	for (const { file, versions, entry } of extensions) {
		if (entry === undefined) {
			continue;
		}
		for (const id of [entry, ...entry.includes].flatMap((part) =>
			listLicenceIds(part.licence),
		)) {
			texts.add(id);
		}
		sections.push(
			heading(entry.name),
			renderComponent(
				{
					...entry,
					version: `${versions.extension}, for DuckDB ${versions.duckdb}`,
				},
				[
					`File: ${path.relative(layout.resources, file).replaceAll("\\", "/")}`,
					...renderIncluded(entry.includes),
				],
			),
		);
	}
	for (const id of [...texts].sort()) {
		sections.push(
			heading(`${id} licence text`),
			readLicenceText(id, directory),
		);
	}
	sections.push(heading("Unresolved"));
	sections.push(
		unresolved.length === 0
			? "Nothing is unresolved."
			: `These files ship without a recorded licence text.\n\n${unresolved.map((file) => `- ${file}`).join("\n")}`,
	);
	return `${sections.join("\n\n")}\n`;
}

const NATIVE_FILE: Record<Platform, RegExp> = {
	darwin: /./,
	win32: /\.dll$/i,
	linux: /\.so(\.\d+)*$/,
};

/** The part of electron-builder's AfterPackContext this hook reads. */
export interface PackContext {
	readonly appOutDir: string;
	readonly electronPlatformName: string;
	readonly packager: {
		readonly appInfo: { readonly productFilename: string };
		readonly info: { readonly framework: { readonly version: string } };
	};
	readonly targets: readonly { readonly name: string }[];
}

export function findLayout(context: PackContext): AppLayout {
	const platform = context.electronPlatformName as Platform;
	const app = path.join(
		context.appOutDir,
		`${context.packager.appInfo.productFilename}.app`,
	);
	const native =
		platform === "darwin"
			? path.join(app, "Contents", "Frameworks")
			: context.appOutDir;
	return {
		platform,
		resources:
			platform === "darwin"
				? path.join(app, "Contents", "Resources")
				: path.join(context.appOutDir, "resources"),
		nativeFiles: readdirSync(native)
			.filter((name) => NATIVE_FILE[platform].test(name))
			.sort(),
		electronVersion: context.packager.info.framework.version,
		hasAppImage: context.targets.some((target) => target.name === "appImage"),
	};
}

/** electron-builder's afterPack hook: it runs before signing, so the file is sealed in. */
export async function afterPack(context: PackContext): Promise<void> {
	const layout = findLayout(context);
	writeFileSync(
		path.join(layout.resources, NOTICES_FILE),
		buildNotices(layout, readManifest()),
	);
}
