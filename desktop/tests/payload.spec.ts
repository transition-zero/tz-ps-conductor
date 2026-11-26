import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
	fetchPinned,
	fetchReleaseAsset,
	type ReleaseAsset,
} from "../scripts/payload.ts";

let cache: string;

test.beforeEach(() => {
	cache = mkdtempSync(path.join(tmpdir(), "desktop-payload-"));
});

test.afterEach(() => {
	rmSync(cache, { recursive: true, force: true });
});

test("refuses an archive whose SHA-256 is not its pin, and drops it", async () => {
	// Arrange
	const pin = {
		url: "https://example.invalid/releases/python.tar.gz",
		sha256: "0".repeat(64),
	};
	const archive = path.join(cache, "python.tar.gz");
	writeFileSync(archive, "not the pinned archive");

	// Act
	const fetched = fetchPinned(pin, cache);

	// Assert
	await expect(fetched).rejects.toThrow(/SHA-256/);
	expect(existsSync(archive)).toBe(false);
});

const WHEEL_SHA256 = createHash("sha256").update("wheel").digest("hex");

interface FakeGitHub {
	readonly apiBase: string;
	readonly authorizations: (string | undefined)[];
	readonly server: Server;
}

async function startFakeGitHub(
	options: { tagStatus?: number } = {},
): Promise<FakeGitHub> {
	const authorizations: (string | undefined)[] = [];
	const server = createServer((request, response) => {
		authorizations.push(request.headers.authorization);
		const { port } = server.address() as AddressInfo;
		if (request.url === "/repos/o/r/releases/tags/v1") {
			response.writeHead(options.tagStatus ?? 200, {
				"Content-Type": "application/json",
			});
			response.end(
				JSON.stringify({
					assets: [{ name: "a.whl", url: `http://127.0.0.1:${port}/assets/7` }],
				}),
			);
		} else if (
			request.url === "/assets/7" &&
			request.headers.accept === "application/octet-stream"
		) {
			response.end("wheel");
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return { apiBase: `http://127.0.0.1:${port}`, authorizations, server };
}

function asset(overrides: Partial<ReleaseAsset> = {}): ReleaseAsset {
	return {
		repo: "o/r",
		tag: "v1",
		name: "a.whl",
		sha256: WHEEL_SHA256,
		...overrides,
	};
}

test.describe("fetchReleaseAsset", () => {
	let github: FakeGitHub;

	test.afterEach(() => {
		github.server.close();
	});

	test("sends the token to the API and the asset when one is given", async () => {
		// Arrange
		github = await startFakeGitHub();

		// Act
		const file = await fetchReleaseAsset(asset(), cache, {
			apiBase: github.apiBase,
			token: "t",
		});

		// Assert
		expect(path.basename(file)).toBe("a.whl");
		expect(readFileSync(file, "utf8")).toBe("wheel");
		expect(github.authorizations).toEqual(["Bearer t", "Bearer t"]);
	});

	test("asks anonymously without a token", async () => {
		// Arrange
		github = await startFakeGitHub();

		// Act
		await fetchReleaseAsset(asset(), cache, { apiBase: github.apiBase });

		// Assert
		expect(github.authorizations).toEqual([undefined, undefined]);
	});

	test("names GH_TOKEN when the release cannot be read", async () => {
		// Arrange
		github = await startFakeGitHub({ tagStatus: 404 });

		// Act
		const fetched = fetchReleaseAsset(asset(), cache, {
			apiBase: github.apiBase,
		});

		// Assert
		await expect(fetched).rejects.toThrow(/GH_TOKEN/);
		await expect(fetched).rejects.toThrow(/o\/r/);
	});

	test("names the asset and tag when the release lacks it", async () => {
		// Arrange
		github = await startFakeGitHub();

		// Act
		const fetched = fetchReleaseAsset(asset({ name: "b.whl" }), cache, {
			apiBase: github.apiBase,
		});

		// Assert
		await expect(fetched).rejects.toThrow(/b\.whl/);
		await expect(fetched).rejects.toThrow(/v1/);
	});

	test("refuses the asset when its SHA-256 is not its pin", async () => {
		// Arrange
		github = await startFakeGitHub();

		// Act
		const fetched = fetchReleaseAsset(
			asset({ sha256: "0".repeat(64) }),
			cache,
			{ apiBase: github.apiBase },
		);

		// Assert
		await expect(fetched).rejects.toThrow(/SHA-256/);
		expect(existsSync(path.join(cache, "a.whl"))).toBe(false);
	});
});
