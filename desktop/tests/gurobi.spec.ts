import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { PYTHON_BUILD, PYTHONS } from "../scripts/payload.ts";
import {
	findGurobiPin,
	GUROBI_PINS,
	gurobiFolderName,
	gurobiPackagePath,
	type InstallProgress,
	installGurobi,
	sweepSolversFolder,
	type WheelPin,
} from "../src/gurobi.ts";

const PYTHON =
	process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const MEMBER = "VERSION = 'fake'\n";

let scratch: string;
let solvers: string;
let wheel: Buffer;
let server: Server;
let origin: string;
const stalled: ServerResponse[] = [];

test.beforeEach(async () => {
	scratch = mkdtempSync(path.join(tmpdir(), "desktop-gurobi-"));
	solvers = path.join(scratch, "solvers");
	const source = path.join(scratch, "source.whl");
	const made = spawnSync(PYTHON, [
		"-I",
		"-c",
		"import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n    z.writestr('gurobipy/__init__.py', sys.argv[2])",
		source,
		MEMBER,
	]);
	expect(made.status, made.stderr.toString()).toBe(0);
	wheel = readFileSync(source);
	server = createServer((request, response) => {
		if (request.url === "/gurobipy.whl") {
			response.end(wheel);
		} else if (request.url === "/truncated.whl") {
			response.end(wheel.subarray(0, wheel.length - 10));
		} else if (request.url === "/stalls.whl") {
			response.write(wheel.subarray(0, 10));
			stalled.push(response);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterEach(async () => {
	for (const response of stalled.splice(0)) {
		response.destroy();
	}
	await new Promise((resolve) => server.close(resolve));
	rmSync(scratch, { recursive: true, force: true });
});

function pinFor(file: string, overrides: Partial<WheelPin> = {}): WheelPin {
	return {
		version: "14.0.0",
		pythonTag: "cp313",
		url: `${origin}/${file}`,
		sizeBytes: wheel.length,
		sha256: createHash("sha256").update(wheel).digest("hex"),
		...overrides,
	};
}

function entries(folder: string): string[] {
	return existsSync(folder) ? readdirSync(folder).sort() : [];
}

test("installs a wheel that matches its pin into the pinned folder", async () => {
	// Arrange
	const pin = pinFor("gurobipy.whl");
	const progress: InstallProgress[] = [];

	// Act
	const result = await installGurobi({
		pin,
		solversFolder: solvers,
		python: PYTHON,
		fetch,
		onProgress: (step) => progress.push(step),
	});

	// Assert
	const folder = path.join(solvers, "gurobipy-14.0.0-cp313");
	expect(result).toEqual({ outcome: "installed", folder });
	expect(
		readFileSync(path.join(folder, "gurobipy", "__init__.py"), "utf8"),
	).toBe(MEMBER);
	expect(entries(solvers)).toEqual(["gurobipy-14.0.0-cp313"]);
	expect(progress.at(-1)).toEqual({
		receivedBytes: wheel.length,
		totalBytes: wheel.length,
	});
});

test("refuses a wheel whose SHA-256 is not its pin, and leaves nothing", async () => {
	// Arrange
	const pin = pinFor("gurobipy.whl", { sha256: "0".repeat(64) });

	// Act
	const result = await installGurobi({
		pin,
		solversFolder: solvers,
		python: PYTHON,
		fetch,
	});

	// Assert
	expect(result.outcome).toBe("refused");
	expect(entries(solvers)).toEqual([]);
});

test("refuses a truncated download as short, and leaves nothing", async () => {
	// Arrange
	const pin = pinFor("truncated.whl");

	// Act
	const result = await installGurobi({
		pin,
		solversFolder: solvers,
		python: PYTHON,
		fetch,
	});

	// Assert
	expect(result).toEqual({
		outcome: "refused",
		message: expect.stringContaining(`${wheel.length - 10} of ${wheel.length}`),
	});
	expect(entries(solvers)).toEqual([]);
});

test("refuses a download larger than its pin without waiting for the rest", async () => {
	// Arrange
	const pin = pinFor("stalls.whl", { sizeBytes: 5 });

	// Act
	const result = await installGurobi({
		pin,
		solversFolder: solvers,
		python: PYTHON,
		fetch,
	});

	// Assert
	expect(result.outcome).toBe("refused");
	expect(entries(solvers)).toEqual([]);
});

test("refuses a download that answers 404, and leaves nothing", async () => {
	// Arrange
	const pin = pinFor("missing.whl");

	// Act
	const result = await installGurobi({
		pin,
		solversFolder: solvers,
		python: PYTHON,
		fetch,
	});

	// Assert
	expect(result).toEqual({
		outcome: "refused",
		message: expect.stringContaining("404"),
	});
	expect(entries(solvers)).toEqual([]);
});

test("refuses when the Python cannot unzip the wheel, and leaves nothing", async () => {
	// Arrange
	const pin = pinFor("gurobipy.whl");

	// Act
	const result = await installGurobi({
		pin,
		solversFolder: solvers,
		python: path.join(scratch, "no-python"),
		fetch,
	});

	// Assert
	expect(result.outcome).toBe("refused");
	expect(entries(solvers)).toEqual([]);
});

test("a cancel leaves nothing, and the next install succeeds", async () => {
	// Arrange
	const cancel = new AbortController();

	// Act
	const cancelled = await installGurobi({
		pin: pinFor("stalls.whl"),
		solversFolder: solvers,
		python: PYTHON,
		fetch,
		signal: cancel.signal,
		onProgress: () => cancel.abort(),
	});
	const left = entries(solvers);
	const next = await installGurobi({
		pin: pinFor("gurobipy.whl"),
		solversFolder: solvers,
		python: PYTHON,
		fetch,
	});

	// Assert
	expect(cancelled).toEqual({ outcome: "cancelled" });
	expect(left).toEqual([]);
	expect(next.outcome).toBe("installed");
});

test("replaces a folder already there", async () => {
	// Arrange
	const folder = path.join(solvers, "gurobipy-14.0.0-cp313");
	mkdirSync(path.join(folder, "gurobipy"), { recursive: true });
	writeFileSync(path.join(folder, "gurobipy", "stale.py"), "");

	// Act
	const result = await installGurobi({
		pin: pinFor("gurobipy.whl"),
		solversFolder: solvers,
		python: PYTHON,
		fetch,
	});

	// Assert
	expect(result.outcome).toBe("installed");
	expect(entries(path.join(folder, "gurobipy"))).toEqual(["__init__.py"]);
	expect(entries(solvers)).toEqual(["gurobipy-14.0.0-cp313"]);
});

test("the start-up sweep removes partials and every Gurobi folder but the configured one", () => {
	// Arrange
	for (const folder of [
		"gurobipy-13.0.0-cp313",
		"gurobipy-14.0.0-cp313",
		"gurobipy-14.0.0-cp313.partial",
		"other",
	]) {
		mkdirSync(path.join(solvers, folder), { recursive: true });
	}
	writeFileSync(path.join(solvers, "gurobipy-14.0.0-cp313.whl.partial"), "");
	const document = {
		gurobi: {
			package_path: "~/solvers/gurobipy-13.0.0-cp313",
			licence_file: "~/gurobi.lic",
		},
	};

	// Act
	sweepSolversFolder(solvers, gurobiPackagePath(document, scratch));

	// Assert
	expect(entries(solvers)).toEqual(["gurobipy-13.0.0-cp313", "other"]);
});

test("the sweep of a folder that does not exist does not throw", () => {
	// Act
	const sweep = () => sweepSolversFolder(path.join(scratch, "none"), undefined);

	// Assert
	expect(sweep).not.toThrow();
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
		"gurobipy-14.0.0-cp313",
	);
});
