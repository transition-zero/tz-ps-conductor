import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export interface Pin {
	readonly url: string;
	readonly sha256: string;
}

const PYTHON_RELEASE =
	"https://github.com/astral-sh/python-build-standalone/releases/download/20261003";
export const PYTHON_BUILD = "cpython-3.13.16%2B20261003";

export const PYTHONS: Record<string, Pin> = {
	"darwin-arm64": {
		url: `${PYTHON_RELEASE}/${PYTHON_BUILD}-aarch64-apple-darwin-install_only.tar.gz`,
		sha256: "d8975d7df4f08f7b1c7aafcdfacbddcec3d366415f2c1a72b2466b6850815933",
	},
	"linux-x64": {
		url: `${PYTHON_RELEASE}/${PYTHON_BUILD}-x86_64-unknown-linux-gnu-install_only.tar.gz`,
		sha256: "0a0272910b10417c659a9312fb3f2d7a6d774da7bd510999be7a3ba83273dc1f",
	},
	"win32-x64": {
		url: `${PYTHON_RELEASE}/${PYTHON_BUILD}-x86_64-pc-windows-msvc-install_only.tar.gz`,
		sha256: "5e100ee3d592ff500f4408a624f054d202e32d9dba8a12b2226bef81083fd778",
	},
};

const TZ_HIGHS_RELEASE =
	"https://github.com/transition-zero/TZ-HiGHS/releases/download/v1.0.0";
const TZ_HIGHS_VERSION = "1.0.0%2Bhighs1.16.0";

function tzHighsPins(
	highspy: [string, string],
	extras: [string, string],
): readonly Pin[] {
	return [
		{
			url: `${TZ_HIGHS_RELEASE}/tz_highspy-${TZ_HIGHS_VERSION}-cp313-cp313-${highspy[0]}.whl`,
			sha256: highspy[1],
		},
		{
			url: `${TZ_HIGHS_RELEASE}/tz_highspy_extras-${TZ_HIGHS_VERSION}-py3-none-${extras[0]}.whl`,
			sha256: extras[1],
		},
	];
}

const MANYLINUX = "manylinux_2_24_x86_64.manylinux_2_28_x86_64";

// Installed over upstream highspy, whose import name it keeps.
const TZ_HIGHS: Record<string, readonly Pin[]> = {
	"darwin-arm64": tzHighsPins(
		[
			"macosx_11_0_arm64",
			"671a502f4c1ab184d7e0f07c07db4bcdfc7aaa5579325c486f6bbf871ba96ccc",
		],
		[
			"macosx_11_0_arm64",
			"ffb30839ecd94f8b8b1befb7cc65baeb9189837813022061cfec5a3834b2ef2b",
		],
	),
	"linux-x64": tzHighsPins(
		[
			MANYLINUX,
			"b580f022d1ca7c5205fc3783f1e20778223c481a7631ce04ae4301d680b00c90",
		],
		[
			MANYLINUX,
			"8638fb514987c048c8822128e7dbccc2f559db2655ce1f747314aa55624794d0",
		],
	),
	"win32-x64": tzHighsPins(
		[
			"win_amd64",
			"6dba4adc90843527f49d51a69b057b4ccbaada4835e02fb2f84f5610929fac92",
		],
		[
			"win_amd64",
			"529e229b02fdf076c3a1c1ed61eabf516d47b429c05492d608fb3905b53c474b",
		],
	),
};

// tz-highspy writes the same files as upstream, so upstream's metadata still being
// there is the only sign that upstream's files may be what runs.
const IS_TZ_HIGHS = `
import importlib.metadata, highspy
importlib.metadata.distribution("tz-highspy")
for upstream in ("highspy", "highspy-extras"):
    try:
        importlib.metadata.distribution(upstream)
    except importlib.metadata.PackageNotFoundError:
        continue
    raise SystemExit(f"upstream {upstream} is installed beside TZ-HiGHS")
highs = highspy.Highs()
highs.setOptionValue("output_flag", False)
assert highs.setOptionValue("solver", "hipo") == highspy.HighsStatus.kOk
`;

const BUNDLED_EXTENSION =
	"tz_ps_datawarehouse.adapters.outbound.postgresql.bundled_extension";

// An unreachable repository, so the check fails if the backend would download anything,
// and the install path, so it fails if the extension came from the home folder.
const LOADS_OFFLINE = `
import asyncpg, duckdb
from pathlib import Path
from ${BUNDLED_EXTENSION} import BUNDLED_EXTENSIONS, load_postgres
connection = duckdb.connect(config={"custom_extension_repository": "http://127.0.0.1:9"})
load_postgres(connection)
loaded, path = connection.execute("SELECT loaded, install_path FROM duckdb_extensions() WHERE extension_name = 'postgres_scanner'").fetchone()
assert loaded and Path(path).is_relative_to(BUNDLED_EXTENSIONS), path
`;

export interface PinRequest {
	readonly headers?: Record<string, string>;
	/** The cached file's name, when the URL's last segment is not one, as with an API asset id. */
	readonly file?: string;
}

/** Downloads into `cache` once; a file already there is checked like a fresh one. */
export async function fetchPinned(
	pin: Pin,
	cache: string,
	request: PinRequest = {},
): Promise<string> {
	const file = path.join(
		cache,
		request.file ??
			decodeURIComponent(path.posix.basename(new URL(pin.url).pathname)),
	);
	if (!existsSync(file)) {
		mkdirSync(cache, { recursive: true });
		const response = await fetch(pin.url, { headers: request.headers });
		if (!response.ok || response.body === null) {
			throw new Error(`${pin.url} answered ${response.status}`);
		}
		const partial = `${file}.partial`;
		await pipeline(
			Readable.fromWeb(response.body as ReadableStream),
			createWriteStream(partial),
		);
		renameSync(partial, file);
	}
	const hash = createHash("sha256");
	await pipeline(createReadStream(file), hash);
	const digest = hash.digest("hex");
	if (digest !== pin.sha256) {
		rmSync(file, { force: true });
		throw new Error(
			`${file} has SHA-256 ${digest}, not the pinned ${pin.sha256}; it was removed`,
		);
	}
	return file;
}

function run(command: string, args: readonly string[], cwd?: string): void {
	console.log(`$ ${command} ${args.join(" ")}`);
	const result = spawnSync(command, args, { cwd, stdio: "inherit" });
	if (result.error !== undefined) {
		throw result.error;
	}
	if (result.status !== 0) {
		throw new Error(`${command} exited ${result.status}`);
	}
}

/** Windows' own bsdtar: the GNU tar Git Bash puts first on PATH reads `C:` as a host. */
function extract(archive: string, destination: string): void {
	mkdirSync(destination, { recursive: true });
	const tar =
		process.platform === "win32"
			? path.join(
					process.env.SystemRoot ?? "C:\\Windows",
					"System32",
					"tar.exe",
				)
			: "tar";
	run(tar, ["-xzf", archive, "-C", destination]);
}

function pythonIn(payload: string): string {
	return process.platform === "win32"
		? path.join(payload, "python", "python.exe")
		: path.join(payload, "python", "bin", "python3");
}

function libraryIn(payload: string): string {
	return process.platform === "win32"
		? path.join(payload, "python", "Lib")
		: path.join(payload, "python", "lib", "python3.13");
}

/** The wheel installs with `--no-deps`, so each member it holds is exported too. */
export function listExportedPackages(
	python: string,
	backend: string,
): string[] {
	const generator = path.join(
		backend,
		"ci_scripts",
		"generate_release_manifest.py",
	);
	return execFileSync(python, ["-I", generator, "--list-released"], {
		encoding: "utf8",
	})
		.trim()
		.split(/\s+/)
		.flatMap((name) => ["--package", name]);
}

function exportRequirements(
	python: string,
	backend: string,
	output: string,
): void {
	run(
		"uv",
		[
			"export",
			"--locked",
			"--no-dev",
			"--no-emit-workspace",
			"--no-header",
			...listExportedPackages(python, backend),
			"--extra",
			"postgresql",
			"--output-file",
			output,
		],
		backend,
	);
}

function directorySize(directory: string): number {
	return readdirSync(directory, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.reduce(
			(total, entry) =>
				total + statSync(path.join(entry.parentPath, entry.name)).size,
			0,
		);
}

// Only these lose their tests and their C, Cython and stub sources, which nothing
// outside them loads. A package left off keeps every file: bottleneck imports its own
// tests when it loads, and the third-party notices tell users the LGPL ones (psycopg)
// ship unmodified.
const TRIMMED_PACKAGES = [
	"dask",
	"geopandas",
	"matplotlib",
	"networkx",
	"numpy",
	"pandas",
	"pyarrow",
	"scipy",
	"shapely",
	"xarray",
];
// The backend imports most of TRIMMED_PACKAGES only when it solves, so the app's own
// import cannot show that one still loads without its tests.
const LOADS_TRIMMED = `
import tz_ps_app.__main__
import dask.dataframe, geopandas, matplotlib, networkx, numpy, pandas, pyarrow.parquet
import pypsa, scipy.optimize, scipy.sparse, shapely, xarray
`;
const UNUSED_STDLIB = ["ensurepip", "idlelib", "test", "tkinter", "turtledemo"];
const UNLOADED_SUFFIXES = new Set([
	".c",
	".cc",
	".cpp",
	".h",
	".hpp",
	".pxd",
	".pxi",
	".pyi",
	".pyx",
]);

function foldersIn(directory: string): string[] {
	return readdirSync(directory, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => path.join(entry.parentPath, entry.name));
}

/** The Windows installer spends milliseconds on each file, so a file's count matters
 * more than its size. */
export function trimPayload(root: string, library: string): void {
	for (const folder of [
		path.join(root, "include"),
		path.join(root, "tcl"),
		...UNUSED_STDLIB.map((name) => path.join(library, name)),
	]) {
		rmSync(folder, { recursive: true, force: true });
	}
	const packages = TRIMMED_PACKAGES.map((name) =>
		path.join(library, "site-packages", name),
	).filter((folder) => existsSync(folder));
	for (const folder of packages) {
		for (const tests of foldersIn(folder).filter(
			(found) => path.basename(found) === "tests",
		)) {
			rmSync(tests, { recursive: true, force: true });
		}
		for (const entry of readdirSync(folder, {
			recursive: true,
			withFileTypes: true,
		})) {
			if (entry.isFile() && UNLOADED_SUFFIXES.has(path.extname(entry.name))) {
				rmSync(path.join(entry.parentPath, entry.name));
			}
		}
		const deepestFirst = foldersIn(folder).sort((a, b) => b.length - a.length);
		for (const empty of deepestFirst) {
			if (readdirSync(empty).length === 0) {
				rmSync(empty, { recursive: true });
			}
		}
	}
}

const STATIC = "libs/tz_ps_app/src/tz_ps_app/static";

export interface PayloadOptions {
	readonly version: string;
	readonly backend: string;
	readonly output: string;
	readonly work: string;
}

/** Builds `output/python`, the standalone Python with Conductor installed. */
export async function buildPayload(options: PayloadOptions): Promise<void> {
	const { version, backend, output, work } = options;
	const key = `${process.platform}-${process.arch}`;
	const pythonPin = PYTHONS[key];
	if (pythonPin === undefined) {
		throw new Error(`No payload is pinned for ${key}`);
	}
	const tzHighs = TZ_HIGHS[key];
	if (tzHighs === undefined) {
		throw new Error(`No TZ-HiGHS is pinned for ${key}`);
	}
	if (!existsSync(path.join(backend, STATIC, "index.html"))) {
		throw new Error(
			"The frontend is not bundled into tz_ps_app; run the root `make bundle` first",
		);
	}
	const cache = path.join(work, "downloads");
	const stage = path.join(work, "stage");
	const wheels = path.join(work, "wheels");
	for (const directory of [output, stage, wheels]) {
		rmSync(directory, { recursive: true, force: true });
	}

	// 1. The standalone Python
	extract(await fetchPinned(pythonPin, cache), output);
	const python = pythonIn(output);

	// 2. The released wheel, stamped with the version
	run(python, [
		"-I",
		path.join(backend, "ci_scripts", "generate_release_manifest.py"),
		"--stage",
		stage,
		"--version",
		version,
	]);
	run("uv", [
		"build",
		"--wheel",
		"--python",
		python,
		"--out-dir",
		wheels,
		stage,
	]);

	// 3. Every third-party package from the lock, then the workspace's own wheels
	const requirements = path.join(work, "requirements.txt");
	exportRequirements(python, backend, requirements);
	const install = ["pip", "install", "--python", python, "--link-mode", "copy"];
	run("uv", [...install, "--require-hashes", "-r", requirements]);
	const built = readdirSync(wheels)
		.filter((name) => name.endsWith(".whl"))
		.map((name) => path.join(wheels, name));
	run("uv", [...install, "--no-deps", ...built]);

	// 3b. TZ-HiGHS in place of upstream HiGHS
	const tzHighsWheels: string[] = [];
	for (const pin of tzHighs) {
		tzHighsWheels.push(await fetchPinned(pin, cache));
	}
	run("uv", [
		"pip",
		"uninstall",
		"--python",
		python,
		"highspy",
		"highspy-extras",
	]);
	run("uv", [...install, "--no-deps", ...tzHighsWheels]);
	run(python, ["-I", "-c", IS_TZ_HIGHS]);

	// 3c. Without what the backend never loads
	trimPayload(path.join(output, "python"), libraryIn(output));
	run(python, ["-I", "-c", LOADS_TRIMMED]);

	// 4. DuckDB's postgres extension, into the folder the backend loads it from
	run(python, [
		"-I",
		"-c",
		`import duckdb; from ${BUNDLED_EXTENSION} import BUNDLED_EXTENSIONS; ` +
			`duckdb.connect(config={"extension_directory": BUNDLED_EXTENSIONS.as_posix()}).execute("INSTALL postgres")`,
	]);
	run(python, ["-I", "-c", LOADS_OFFLINE]);

	// 4b. The third-party notices, read from what is now installed
	run(python, [
		"-I",
		path.join(backend, "ci_scripts", "write_third_party_notices.py"),
		"--output",
		path.join(output, "THIRD_PARTY_NOTICES.txt"),
		"--include",
		path.join(backend, STATIC, "THIRD_PARTY_NOTICES.txt"),
	]);

	// 5. Bytecode for the standard library and site-packages, checked by hash rather
	// than by the source's mtime, which an installer need not keep. The Tcl data trees
	// beside it hold sample .py files that are not valid Python.
	run(python, [
		"-I",
		"-m",
		"compileall",
		"-q",
		"-f",
		"-j",
		"0",
		"--invalidation-mode",
		"unchecked-hash",
		libraryIn(output),
	]);

	// 6. What it weighs
	const sizes = {
		target: key,
		version,
		python_bytes: directorySize(path.join(output, "python")),
	};
	writeFileSync(
		path.join(work, "sizes.json"),
		`${JSON.stringify(sizes, null, 2)}\n`,
	);
	console.log(JSON.stringify(sizes, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const desktop = path.join(import.meta.dirname, "..");
	const { values } = parseArgs({
		options: { version: { type: "string", default: "0.0.0+dev" } },
	});
	await buildPayload({
		version: values.version,
		backend: path.join(desktop, "..", "backend"),
		output: path.join(desktop, "payload"),
		work: path.join(desktop, "payload-build"),
	});
}
