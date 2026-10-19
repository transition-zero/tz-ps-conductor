import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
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

interface Target {
	readonly python: Pin;
	readonly git: Pin;
}

const PYTHON_RELEASE =
	"https://github.com/astral-sh/python-build-standalone/releases/download/20261003";
const PYTHON_BUILD = "cpython-3.13.16%2B20261003";
const GIT_VERSION = "v2.53.0";
const DUGITE_TAG = "v2.53.0-4";
const DUGITE_RELEASE = `https://github.com/desktop/dugite-native/releases/download/${DUGITE_TAG}`;
const DUGITE_BUILD = "dugite-native-v2.53.0-4098283";

const TARGETS: Record<string, Target> = {
	"darwin-arm64": {
		python: {
			url: `${PYTHON_RELEASE}/${PYTHON_BUILD}-aarch64-apple-darwin-install_only.tar.gz`,
			sha256:
				"d8975d7df4f08f7b1c7aafcdfacbddcec3d366415f2c1a72b2466b6850815933",
		},
		git: {
			url: `${DUGITE_RELEASE}/${DUGITE_BUILD}-macOS-arm64.tar.gz`,
			sha256:
				"f9dc64635a5b62fbd7ad95db73268bbb8912255ac516d65d37bf7af22fcb8ffe",
		},
	},
	"linux-x64": {
		python: {
			url: `${PYTHON_RELEASE}/${PYTHON_BUILD}-x86_64-unknown-linux-gnu-install_only.tar.gz`,
			sha256:
				"0a0272910b10417c659a9312fb3f2d7a6d774da7bd510999be7a3ba83273dc1f",
		},
		git: {
			url: `${DUGITE_RELEASE}/${DUGITE_BUILD}-ubuntu-x64.tar.gz`,
			sha256:
				"cca76aa31ad9e835e771ee7f55b73934777fbd8d16757a10d307ba06de860901",
		},
	},
	"win32-x64": {
		python: {
			url: `${PYTHON_RELEASE}/${PYTHON_BUILD}-x86_64-pc-windows-msvc-install_only.tar.gz`,
			sha256:
				"5e100ee3d592ff500f4408a624f054d202e32d9dba8a12b2226bef81083fd778",
		},
		git: {
			url: `${DUGITE_RELEASE}/${DUGITE_BUILD}-windows-x64.tar.gz`,
			sha256:
				"7b76bc5c32c0d7c5984efdc2a8a32697cf1e8a43bc55176fbf9869c0ee995130",
		},
	},
};

// Neither archive carries the GPL text its git is distributed under.
const GIT_NOTICES: Record<string, Pin> = {
	"COPYING-git.txt": {
		url: `https://raw.githubusercontent.com/git/git/${GIT_VERSION}/COPYING`,
		sha256: "5b2198d1645f767585e8a88ac0499b04472164c0d2da22e75ecf97ef443ab32e",
	},
	"COPYING-dugite-native.txt": {
		url: `https://raw.githubusercontent.com/desktop/dugite-native/${DUGITE_TAG}/LICENSE.md`,
		sha256: "db296f2f7f35bca3a174efb0eb392b3b17bd94b341851429a3dff411b1c2fc73",
	},
};

const GIT_README = `This is Git ${GIT_VERSION.slice(1)}, as dugite-native ${DUGITE_TAG} builds it.
Both are distributed under the GNU General Public License, version 2: see
COPYING-git.txt and COPYING-dugite-native.txt. Their source:
  https://github.com/git/git/tree/${GIT_VERSION}
  https://github.com/desktop/dugite-native/tree/${DUGITE_TAG}
`;

// The wheel leaves the Calliope members out, so the desktop installs them beside it.
const CALLIOPE_MEMBERS = [
	"tz_ps_calliope",
	"tz_ps_reader_calliope",
	"tz_ps_solver_calliope",
];
// tz-ps-app owns `serve`; the root project's calliope extra names the Calliope members.
const EXPORTED = [
	"--package",
	"tz-ps-app",
	"--package",
	"tz-ps-composer-backend",
];

/** Downloads into `cache` once; a file already there is checked like a fresh one. */
export async function fetchPinned(pin: Pin, cache: string): Promise<string> {
	const file = path.join(
		cache,
		decodeURIComponent(path.posix.basename(new URL(pin.url).pathname)),
	);
	if (!existsSync(file)) {
		mkdirSync(cache, { recursive: true });
		const response = await fetch(pin.url);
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

function capture(command: string, args: readonly string[]): string {
	const result = spawnSync(command, args, { encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`${command} exited ${result.status}: ${result.stderr}`);
	}
	return result.stdout;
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

function exportRequirements(
	backend: string,
	output: string,
	extras: readonly string[],
): void {
	run(
		"uv",
		[
			"export",
			"--frozen",
			"--no-dev",
			"--no-emit-workspace",
			"--no-header",
			...EXPORTED,
			...extras,
			"--output-file",
			output,
		],
		backend,
	);
}

function requirementNames(file: string): Set<string> {
	return new Set(
		[...readFileSync(file, "utf8").matchAll(/^([A-Za-z0-9._-]+)==/gm)].map(
			(match) => (match[1] ?? "").toLowerCase(),
		),
	);
}

// A name the lock holds only for another platform has no distribution here.
const SIZE_OF_DISTRIBUTIONS = `
import importlib.metadata as metadata, json, sys
total = 0
for name in sys.argv[1:]:
    try:
        distribution = metadata.distribution(name)
    except metadata.PackageNotFoundError:
        continue
    for file in distribution.files or []:
        located = distribution.locate_file(file)
        if located.is_file():
            total += located.stat().st_size
print(json.dumps(total))
`;

function directorySize(directory: string): number {
	return readdirSync(directory, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.reduce(
			(total, entry) =>
				total + statSync(path.join(entry.parentPath, entry.name)).size,
			0,
		);
}

export interface PayloadOptions {
	readonly version: string;
	readonly backend: string;
	readonly output: string;
	readonly work: string;
}

/** Builds `output/python`, the standalone Python with Composer and Calliope installed,
 * and `output/git`, dugite-native's git with its notices. */
export async function buildPayload(options: PayloadOptions): Promise<void> {
	const { version, backend, output, work } = options;
	const key = `${process.platform}-${process.arch}`;
	const target = TARGETS[key];
	if (target === undefined) {
		throw new Error(`No payload is pinned for ${key}`);
	}
	if (
		!existsSync(
			path.join(backend, "libs/tz_ps_app/src/tz_ps_app/static/index.html"),
		)
	) {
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
	extract(await fetchPinned(target.python, cache), output);
	const python = pythonIn(output);

	// 2. The released wheel, stamped with the version, and the Calliope members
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
	for (const member of CALLIOPE_MEMBERS) {
		run("uv", [
			"build",
			"--wheel",
			"--python",
			python,
			"--out-dir",
			wheels,
			path.join(backend, "libs", member),
		]);
	}

	// 3. Every third-party package from the lock, then the workspace's own wheels
	const requirements = path.join(work, "requirements.txt");
	const withoutCalliope = path.join(work, "requirements-without-calliope.txt");
	exportRequirements(backend, requirements, ["--extra", "calliope"]);
	exportRequirements(backend, withoutCalliope, []);
	const install = ["pip", "install", "--python", python, "--link-mode", "copy"];
	run("uv", [...install, "--require-hashes", "-r", requirements]);
	const built = readdirSync(wheels)
		.filter((name) => name.endsWith(".whl"))
		.map((name) => path.join(wheels, name));
	run("uv", [...install, "--no-deps", ...built]);
	run(python, ["-I", "-c", "import tz_ps_app.__main__, tz_ps_solver_calliope"]);

	// 4. Bytecode for everything, checked by hash rather than by the source's mtime,
	// which an installer need not keep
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
		path.join(output, "python"),
	]);

	// 5. Git and its notices
	const git = path.join(output, "git");
	extract(await fetchPinned(target.git, cache), git);
	for (const [name, pin] of Object.entries(GIT_NOTICES)) {
		writeFileSync(
			path.join(git, name),
			readFileSync(await fetchPinned(pin, cache)),
		);
	}
	writeFileSync(path.join(git, "README.txt"), GIT_README);

	// 6. What it weighs
	const onlyCalliope = [...requirementNames(requirements)].filter(
		(name) => !requirementNames(withoutCalliope).has(name),
	);
	const calliopeBytes = Number(
		capture(python, [
			"-I",
			"-c",
			SIZE_OF_DISTRIBUTIONS,
			...onlyCalliope,
			...CALLIOPE_MEMBERS.map((member) => member.replaceAll("_", "-")),
		]),
	);
	const sizes = {
		target: key,
		version,
		python_bytes: directorySize(path.join(output, "python")),
		git_bytes: directorySize(git),
		calliope_bytes: calliopeBytes,
		calliope_only_distributions: onlyCalliope.sort(),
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
