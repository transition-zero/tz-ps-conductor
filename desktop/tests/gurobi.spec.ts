import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import { PYTHON_BUILD, PYTHONS } from "../scripts/payload.ts";
import {
	findGurobiPin,
	GUROBI_PINS,
	gurobiFolderName,
	type InstallOptions,
	type InstallProgress,
	type InstallResult,
	installGurobi,
	isGurobiOffered,
	parseGurobiFolderName,
	sweepSolversAtStartUp,
	sweepSolversFolder,
	type WheelPin,
} from "../src/gurobi.ts";

const PYTHON =
	process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const MEMBER = "VERSION = 'fake'\n";
const FOLDER = "gurobipy-14.0.0-cp313";
// Spawned without a shell, so Windows cannot run a stand-in script.
const STAND_IN_SKIP = "a stand-in Python is a shell script";
const windows = process.platform === "win32";

let scratch: string | undefined;

test.afterEach(() => {
	if (scratch !== undefined) {
		rmSync(scratch, { recursive: true, force: true });
		scratch = undefined;
	}
});

function makeScratch(): string {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-gurobi-"));
	return scratch;
}

function entries(folder: string): string[] {
	return existsSync(folder) ? readdirSync(folder).sort() : [];
}

test.describe("install", () => {
	let solvers: string;
	let wheel: Buffer;
	let server: Server | undefined;
	let origin: string;
	const stalled: ServerResponse[] = [];
	const NOT_A_ZIP = Buffer.from("not a zip file");
	let standIns = 0;
	let refusedBodyClosed = false;

	test.beforeEach(async () => {
		const folder = makeScratch();
		solvers = path.join(folder, "solvers");
		const source = path.join(folder, "source.whl");
		const made = spawnSync(PYTHON, [
			"-I",
			"-c",
			"import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n    z.writestr('gurobipy/__init__.py', sys.argv[2])",
			source,
			MEMBER,
		]);
		expect(made.status, made.stderr?.toString()).toBe(0);
		wheel = readFileSync(source);
		const listening = createServer((request, response) => {
			if (request.url === "/gurobipy.whl") {
				response.end(wheel);
			} else if (request.url === "/truncated.whl") {
				response.end(wheel.subarray(0, wheel.length - 10));
			} else if (request.url === "/not-a-zip.whl") {
				response.end(NOT_A_ZIP);
			} else if (request.url === "/missing-stalls.whl") {
				response.writeHead(404).write("not found");
				response.once("close", () => {
					refusedBodyClosed = true;
				});
				stalled.push(response);
			} else if (request.url === "/stalls.whl") {
				response.write(wheel.subarray(0, 10));
				stalled.push(response);
			} else {
				response.writeHead(404).end();
			}
		});
		await new Promise<void>((resolve) =>
			listening.listen(0, "127.0.0.1", resolve),
		);
		server = listening;
		origin = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
	});

	test.afterEach(async () => {
		for (const response of stalled.splice(0)) {
			response.destroy();
		}
		const listening = server;
		server = undefined;
		if (listening !== undefined) {
			await new Promise((resolve) => listening.close(resolve));
		}
	});

	function pinFor(file: string, overrides: Partial<WheelPin> = {}): WheelPin {
		const body = file === "not-a-zip.whl" ? NOT_A_ZIP : wheel;
		return {
			version: "14.0.0",
			pythonTag: "cp313",
			url: `${origin}/${file}`,
			sizeBytes: body.length,
			sha256: createHash("sha256").update(body).digest("hex"),
			...overrides,
		};
	}

	function install(
		pin: WheelPin,
		options: Partial<InstallOptions> = {},
	): ReturnType<typeof installGurobi> {
		return installGurobi({
			pin,
			solversFolder: solvers,
			python: PYTHON,
			fetch,
			...options,
		});
	}

	function standIn(script: string): string {
		standIns += 1;
		const file = path.join(scratch as string, `python-${standIns}`);
		writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
		return file;
	}

	function recordingPython(marker: string): string {
		return standIn(`touch '${marker}'\nexit 1`);
	}

	test("installs a wheel that matches its pin into the pinned folder", async () => {
		// Arrange
		const progress: InstallProgress[] = [];

		// Act
		const result = await install(pinFor("gurobipy.whl"), {
			onProgress: (step) => progress.push(step),
		});

		// Assert
		const folder = path.join(solvers, FOLDER);
		expect(result).toEqual({ outcome: "installed", folder });
		expect(
			readFileSync(path.join(folder, "gurobipy", "__init__.py"), "utf8"),
		).toBe(MEMBER);
		expect(entries(solvers)).toEqual([FOLDER]);
		expect(progress.at(-1)).toEqual({
			receivedBytes: wheel.length,
			totalBytes: wheel.length,
		});
	});

	test("refuses a wheel whose SHA-256 is not its pin before unzipping it, and leaves nothing", async () => {
		test.skip(windows, STAND_IN_SKIP);
		// Arrange
		const marker = path.join(scratch as string, "unzipped");

		// Act
		const result = await install(
			pinFor("gurobipy.whl", { sha256: "0".repeat(64) }),
			{ python: recordingPython(marker) },
		);

		// Assert
		expect(result).toEqual({
			outcome: "refused",
			message: expect.stringContaining("SHA-256"),
		});
		expect(existsSync(marker)).toBe(false);
		expect(entries(solvers)).toEqual([]);
	});

	test("refuses a truncated download as short before unzipping it, and leaves nothing", async () => {
		test.skip(windows, STAND_IN_SKIP);
		// Arrange
		const marker = path.join(scratch as string, "unzipped");

		// Act
		const result = await install(pinFor("truncated.whl"), {
			python: recordingPython(marker),
		});

		// Assert
		expect(result).toEqual({
			outcome: "refused",
			message: expect.stringContaining(
				`${wheel.length - 10} of ${wheel.length}`,
			),
		});
		expect(existsSync(marker)).toBe(false);
		expect(entries(solvers)).toEqual([]);
	});

	test("refuses a download larger than its pin without waiting for the rest", async () => {
		// Act
		const result = await install(pinFor("stalls.whl", { sizeBytes: 5 }));

		// Assert
		expect(result.outcome).toBe("refused");
		expect(entries(solvers)).toEqual([]);
	});

	test("refuses a download that answers 404, and leaves nothing", async () => {
		// Act
		const result = await install(pinFor("missing.whl"));

		// Assert
		expect(result).toEqual({
			outcome: "refused",
			message: expect.stringContaining("404"),
		});
		expect(entries(solvers)).toEqual([]);
	});

	test("stops reading the body of a download it refuses", async () => {
		// Act
		const result = await install(pinFor("missing-stalls.whl"));

		// Assert
		expect(result.outcome).toBe("refused");
		await expect.poll(() => refusedBodyClosed).toBe(true);
	});

	test("refuses a wheel the Python cannot unzip, and leaves nothing", async () => {
		// Act
		const result = await install(pinFor("not-a-zip.whl"));

		// Assert
		expect(result).toEqual({
			outcome: "refused",
			message: expect.stringMatching(/unzip/i),
		});
		expect(entries(solvers)).toEqual([]);
	});

	test("refuses when the Python cannot be started, and leaves nothing", async () => {
		// Act
		const result = await install(pinFor("gurobipy.whl"), {
			python: path.join(scratch as string, "no-python"),
		});

		// Assert
		expect(result.outcome).toBe("refused");
		expect(entries(solvers)).toEqual([]);
	});

	test("a cancel during the download leaves nothing, and the next install succeeds", async () => {
		// Arrange
		const cancel = new AbortController();

		// Act
		const cancelled = await install(pinFor("stalls.whl"), {
			signal: cancel.signal,
			onProgress: () => cancel.abort(),
		});
		const left = entries(solvers);
		const next = await install(pinFor("gurobipy.whl"));

		// Assert
		expect(cancelled).toEqual({ outcome: "cancelled" });
		expect(left).toEqual([]);
		expect(next.outcome).toBe("installed");
	});

	test("a cancel during the unzip waits for the Python to stop, and leaves nothing", async () => {
		test.skip(windows, STAND_IN_SKIP);
		// Arrange
		const started = path.join(scratch as string, "started");
		const stopped = path.join(scratch as string, "stopped");
		const python = standIn(
			[
				`trap 'sleep 0.2; mkdir -p "$6"; touch "$6/late" "${stopped}"; exit 1' TERM`,
				`touch '${started}'`,
				"while :; do sleep 0.05; done",
			].join("\n"),
		);
		const cancel = new AbortController();

		// Act
		const installing = install(pinFor("gurobipy.whl"), {
			python,
			signal: cancel.signal,
		});
		await expect.poll(() => existsSync(started)).toBe(true);
		cancel.abort();
		const result = await installing;
		await expect.poll(() => existsSync(stopped)).toBe(true);

		// Assert
		expect(result).toEqual({ outcome: "cancelled" });
		expect(entries(solvers)).toEqual([]);
	});

	test("a second install while one runs is refused, and the first is intact", async () => {
		// Act
		const [first, second] = await Promise.all([
			install(pinFor("gurobipy.whl")),
			install(pinFor("gurobipy.whl")),
		]);

		// Assert
		expect(first.outcome).toBe("installed");
		expect(second.outcome).toBe("refused");
		expect(
			readFileSync(
				path.join(solvers, FOLDER, "gurobipy", "__init__.py"),
				"utf8",
			),
		).toBe(MEMBER);
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("replaces a folder already there", async () => {
		// Arrange
		const folder = path.join(solvers, FOLDER);
		mkdirSync(path.join(folder, "gurobipy"), { recursive: true });
		writeFileSync(path.join(folder, "gurobipy", "stale.py"), "");

		// Act
		const result = await install(pinFor("gurobipy.whl"));

		// Assert
		expect(result.outcome).toBe("installed");
		expect(entries(path.join(folder, "gurobipy"))).toEqual(["__init__.py"]);
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("replaces a folder through a rename that is refused for a moment", async () => {
		test.skip(windows, STAND_IN_SKIP);
		test.skip(process.getuid?.() === 0, "root ignores folder permissions");
		// Arrange
		mkdirSync(path.join(solvers, FOLDER, "gurobipy"), { recursive: true });
		const python = standIn(
			[
				'mkdir -p "$6/gurobipy"',
				`printf '%s' "${MEMBER.trim()}" > "$6/gurobipy/__init__.py"`,
				`chmod a-w '${solvers}'`,
				`(sleep 0.3; chmod u+w '${solvers}') > /dev/null 2>&1 &`,
			].join("\n"),
		);

		// Act
		const result = await install(pinFor("gurobipy.whl"), { python });

		// Assert
		expect(result.outcome).toBe("installed");
		expect(entries(path.join(solvers, FOLDER, "gurobipy"))).toEqual([
			"__init__.py",
		]);
	});

	test("keeps the folder already there when the new one cannot take its place", async () => {
		test.skip(windows, STAND_IN_SKIP);
		// Arrange
		mkdirSync(path.join(solvers, FOLDER, "gurobipy"), { recursive: true });
		writeFileSync(path.join(solvers, FOLDER, "gurobipy", "stale.py"), "");

		// Act
		const result = await install(pinFor("gurobipy.whl"), {
			python: standIn("exit 0"),
		});

		// Assert
		expect(result.outcome).toBe("refused");
		expect(entries(path.join(solvers, FOLDER, "gurobipy"))).toEqual([
			"stale.py",
		]);
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("reports a replacement that fails after a cancel as refused, not cancelled", async () => {
		test.skip(windows, STAND_IN_SKIP);
		test.skip(process.getuid?.() === 0, "root ignores folder permissions");
		// Arrange
		mkdirSync(path.join(solvers, FOLDER), { recursive: true });
		const started = path.join(scratch as string, "started");
		const python = standIn(
			[`mkdir -p "$6"`, `chmod a-w '${solvers}'`, `touch '${started}'`].join(
				"\n",
			),
		);
		const cancel = new AbortController();
		let result: InstallResult;

		// Act
		const installing = install(pinFor("gurobipy.whl"), {
			python,
			signal: cancel.signal,
		});
		try {
			await expect.poll(() => existsSync(started)).toBe(true);
			// The stand-in has exited, so publishing starts within milliseconds and its
			// renames retry for about 1.5 s; this aims at the middle of that window.
			await delay(700);
			cancel.abort();
			result = await installing;
		} finally {
			chmodSync(solvers, 0o755);
		}

		// Assert
		expect(result).toEqual({
			outcome: "refused",
			message: expect.stringContaining("EACCES"),
		});
	});

	test("names a replaced folder it cannot delete as unfinished, not as a backup", async () => {
		test.skip(windows, "folder permissions");
		test.skip(process.getuid?.() === 0, "root ignores folder permissions");
		// Arrange
		const held = path.join(solvers, FOLDER, "gurobipy");
		mkdirSync(held, { recursive: true });
		writeFileSync(path.join(held, "stale.py"), "");
		chmodSync(held, 0o555);
		let result: InstallResult;
		let left: string[];

		// Act
		try {
			result = await install(pinFor("gurobipy.whl"));
			left = entries(solvers);
		} finally {
			for (const entry of readdirSync(solvers, {
				recursive: true,
				withFileTypes: true,
			})) {
				if (entry.isDirectory()) {
					chmodSync(path.join(entry.parentPath, entry.name), 0o755);
				}
			}
		}

		// Assert
		expect(result.outcome).toBe("installed");
		expect(left.filter((name) => name !== FOLDER)).toEqual([
			expect.stringContaining(".partial-"),
		]);
	});
});

test.describe("sweep", () => {
	let solvers: string;

	test.beforeEach(() => {
		solvers = path.join(makeScratch(), "solvers");
	});

	function makeFolders(...names: string[]): void {
		for (const name of names) {
			mkdirSync(path.join(solvers, name), { recursive: true });
		}
	}

	function writeConfig(text: string): string {
		const folder = path.join(path.dirname(solvers), "tz-ps-conductor");
		mkdirSync(folder, { recursive: true });
		writeFileSync(path.join(folder, "config.json"), text);
		return folder;
	}

	test("at start-up removes partials, backups and every Gurobi folder but the one the config names", () => {
		// Arrange
		makeFolders(
			"gurobipy-13.0.0-cp313",
			FOLDER,
			`${FOLDER}.partial-a1b2c3`,
			`${FOLDER}.backup-d4e5f6`,
			"other",
		);
		writeConfig(
			JSON.stringify({
				gurobi: {
					package_path: "~/solvers/gurobipy-13.0.0-cp313",
					licence_file: "~/gurobi.lic",
				},
			}),
		);

		// Act
		sweepSolversAtStartUp({}, path.dirname(solvers), solvers);

		// Assert
		expect(entries(solvers)).toEqual(["gurobipy-13.0.0-cp313", "other"]);
	});

	test("at start-up removes every Gurobi folder when there is no config file", () => {
		// Arrange
		makeFolders(FOLDER, "other");

		// Act
		sweepSolversAtStartUp({}, path.dirname(solvers), solvers);

		// Assert
		expect(entries(solvers)).toEqual(["other"]);
	});

	test("at start-up keeps every Gurobi folder while the config file cannot be read", () => {
		// Arrange
		makeFolders(FOLDER);
		writeConfig("{ not json");

		// Act
		sweepSolversAtStartUp({}, path.dirname(solvers), solvers);

		// Assert
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("at start-up keeps every Gurobi folder while the gurobi section or its folder is not the shape the backend reads", () => {
		for (const gurobi of [
			{ package_path: 5, licence_file: "~/gurobi.lic" },
			{ package_path: ["~/solvers"], licence_file: "~/gurobi.lic" },
			{ package_path: { path: "~/solvers" }, licence_file: "~/gurobi.lic" },
			"~/solvers",
		]) {
			// Arrange
			makeFolders(FOLDER);
			writeConfig(JSON.stringify({ gurobi }));

			// Act
			sweepSolversAtStartUp({}, path.dirname(solvers), solvers);

			// Assert
			expect(entries(solvers), JSON.stringify(gurobi)).toEqual([FOLDER]);
		}
	});

	test("at start-up keeps every Gurobi folder while the config folder cannot be reached", () => {
		test.skip(windows, "folder permissions");
		test.skip(process.getuid?.() === 0, "root ignores folder permissions");
		// Arrange
		makeFolders(FOLDER);
		const folder = writeConfig("{}");
		chmodSync(folder, 0o000);

		// Act
		try {
			sweepSolversAtStartUp({}, path.dirname(solvers), solvers);
		} finally {
			chmodSync(folder, 0o755);
		}

		// Assert
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("does not restore a backup a finished replacement left", () => {
		// Arrange
		makeFolders(path.join(`${FOLDER}.partial-a1b2c3`, "gurobipy"));

		// Act
		sweepSolversFolder(solvers, path.join(solvers, FOLDER));

		// Assert
		expect(entries(solvers)).toEqual([]);
	});

	test("keeps the configured folder named with other letter case", () => {
		// Arrange
		makeFolders(FOLDER, "gurobipy-13.0.0-cp313");
		test.skip(
			!existsSync(path.join(solvers, FOLDER.toUpperCase())),
			"a case-sensitive file system",
		);

		// Act
		sweepSolversFolder(solvers, path.join(solvers, FOLDER.toUpperCase()));

		// Assert
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("keeps the configured folder named through a link", () => {
		// Arrange
		makeFolders(FOLDER, "gurobipy-13.0.0-cp313");
		const alias = path.join(path.dirname(solvers), "alias");
		symlinkSync(solvers, alias, "junction");

		// Act
		sweepSolversFolder(solvers, path.join(alias, FOLDER));

		// Assert
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("keeps a Gurobi folder that holds the configured one", () => {
		// Arrange
		makeFolders(path.join(FOLDER, "site"), "gurobipy-13.0.0-cp313");

		// Act
		sweepSolversFolder(solvers, path.join(solvers, FOLDER, "site"));

		// Assert
		expect(entries(solvers)).toEqual([FOLDER]);
	});

	test("restores the configured folder from its backup before sweeping", () => {
		// Arrange
		makeFolders(path.join(`${FOLDER}.backup-a1b2c3`, "gurobipy"));

		// Act
		sweepSolversFolder(solvers, path.join(solvers, FOLDER));

		// Assert
		expect(entries(solvers)).toEqual([FOLDER]);
		expect(entries(path.join(solvers, FOLDER))).toEqual(["gurobipy"]);
	});

	test("deletes no install while the configured folder cannot be found", () => {
		// Arrange
		makeFolders("gurobipy-13.0.0-cp313", `${FOLDER}.partial-a1b2c3`);

		// Act
		sweepSolversFolder(solvers, path.join(solvers, FOLDER));

		// Assert
		expect(entries(solvers)).toEqual(["gurobipy-13.0.0-cp313"]);
	});

	test("does not throw for a folder that does not exist", () => {
		// Act
		const sweep = () => sweepSolversFolder(solvers, undefined);

		// Assert
		expect(sweep).not.toThrow();
	});
});

test("every pin's Python tag is the payload's Python", () => {
	// Arrange
	const [major, minor] =
		/^cpython-(\d+)\.(\d+)\./.exec(PYTHON_BUILD)?.slice(1) ?? [];

	// Act
	const tags = Object.values(GUROBI_PINS).map((pin) => pin.pythonTag);

	// Assert
	expect(tags).toEqual(tags.map(() => `cp${major}${minor}`));
});

test("pins a wheel for each platform the payload packages, and none for Linux arm64", () => {
	// Act
	const pinned = Object.keys(PYTHONS).map((key) => {
		const [platform, arch] = key.split("-") as [NodeJS.Platform, string];
		return findGurobiPin(platform, arch);
	});

	// Assert
	for (const pin of pinned) {
		expect(pin).toBeDefined();
		expect(path.posix.basename(new URL(pin?.url ?? "").pathname)).toMatch(
			`gurobipy-${pin?.version}-${pin?.pythonTag}-${pin?.pythonTag}-`,
		);
	}
	expect(Object.keys(GUROBI_PINS).sort()).toEqual(Object.keys(PYTHONS).sort());
	expect(findGurobiPin("linux", "arm64")).toBeUndefined();
	expect(gurobiFolderName(GUROBI_PINS["darwin-arm64"] as WheelPin)).toBe(
		FOLDER,
	);
	for (const pin of Object.values(GUROBI_PINS)) {
		expect(parseGurobiFolderName(gurobiFolderName(pin))).toEqual({
			version: pin.version,
			pythonTag: pin.pythonTag,
		});
	}
});

test("reads whether the backend offers Gurobi from the PyPSA solver's allowed values", async () => {
	// Arrange
	const answers: Record<string, () => [number, unknown]> = {
		"/with": () => [
			200,
			{
				items: [
					{
						name: "solver",
						allowed_values: [
							{ value: "highs", label: "TZ-HiGHS" },
							{ value: "gurobi", label: "Gurobi" },
						],
					},
				],
			},
		],
		"/without": () => [
			200,
			{
				items: [
					{
						name: "solver",
						allowed_values: [{ value: "highs", label: "TZ-HiGHS" }],
					},
				],
			},
		],
		"/no-pypsa": () => [404, {}],
		"/failing": () => [500, {}],
	};
	const server = createServer((request, response) => {
		const prefix = Object.keys(answers).find(
			(key) => request.url === `${key}/api/frameworks/pypsa/solve-options`,
		);
		const [status, body] =
			prefix === undefined
				? [418, {}]
				: (answers[prefix] as () => [number, unknown])();
		response.writeHead(status, { "content-type": "application/json" });
		response.end(JSON.stringify(body));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	// Act
	let offered: (boolean | undefined)[];
	try {
		offered = await Promise.all(
			Object.keys(answers).map((prefix) =>
				isGurobiOffered(`${origin}${prefix}`),
			),
		);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
	const closed = await isGurobiOffered(origin);

	// Assert
	expect(offered).toEqual([true, false, false, undefined]);
	expect(closed).toBeUndefined();
});
