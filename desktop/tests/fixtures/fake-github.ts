// Stands in for github.com and its API, as a GitHub Enterprise host would: the API under
// /api/v3, release pages and downloads under /<owner>/<repo>/releases. A private
// repository answers 404 to any request without its token, as GitHub does, and serves an
// asset only through the API, redirecting to storage that refuses an Authorization
// header, as S3 does.
import { readFileSync, statSync } from "node:fs";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { OWNER, REPO } from "../../src/updates.ts";

export interface FakeRelease {
	readonly tag: string;
	readonly prerelease?: boolean;
	readonly draft?: boolean;
	/** Served as the release's page in place of its own. */
	readonly htmlUrl?: string;
	/** Asset name to the file that holds it. */
	readonly assets?: Readonly<Record<string, string>>;
}

export interface FakeGitHubOptions {
	/** Newest first, as GitHub lists them. */
	readonly releases: readonly FakeRelease[];
	/** Set, the repository is private and every request needs it. */
	readonly token?: string;
}

export interface ServedRequest {
	readonly path: string;
	readonly status: number;
	readonly range?: string;
	readonly authorized: boolean;
	readonly bytes: number;
}

export interface FakeGitHub {
	readonly url: string;
	readonly requests: ServedRequest[];
	/** The bytes of an asset's content sent so far, over every request for it. */
	bytesServed(name: string): number;
	/** Adds a release as the newest. */
	publish(release: FakeRelease): void;
	close(): Promise<void>;
}

interface Asset {
	readonly id: number;
	readonly name: string;
	readonly file: string;
	readonly release: FakeRelease;
}

export async function startFakeGitHub(
	options: FakeGitHubOptions,
): Promise<FakeGitHub> {
	const releases: FakeRelease[] = [];
	const assets: Asset[] = [];
	function publish(release: FakeRelease): void {
		releases.unshift(release);
		for (const [name, file] of Object.entries(release.assets ?? {})) {
			assets.push({ id: assets.length + 1, name, file, release });
		}
	}
	for (const release of [...options.releases].reverse()) {
		publish(release);
	}
	const requests: ServedRequest[] = [];
	const served = new Map<string, number>();
	let url = "";
	let storageUrl = "";
	const repoPath = `/${OWNER}/${REPO}`;
	const apiPath = `/api/v3/repos/${OWNER}/${REPO}`;

	function authorized(request: IncomingMessage): boolean {
		const header = request.headers.authorization;
		return (
			header !== undefined &&
			options.token !== undefined &&
			header.replace(/^(token|Bearer) /, "") === options.token
		);
	}

	function releaseJson(release: FakeRelease) {
		return {
			id: releases.length - releases.indexOf(release),
			tag_name: release.tag,
			name: release.tag,
			draft: release.draft ?? false,
			prerelease: release.prerelease ?? false,
			html_url:
				release.htmlUrl ?? `${url}${repoPath}/releases/tag/${release.tag}`,
			assets: assets
				.filter((asset) => asset.release === release)
				.map((asset) => assetJson(asset)),
		};
	}

	function assetJson(asset: Asset) {
		return {
			id: asset.id,
			name: asset.name,
			size: statSync(asset.file).size,
			url: `${url}${apiPath}/releases/assets/${asset.id}`,
			browser_download_url: `${url}${repoPath}/releases/download/${asset.release.tag}/${asset.name}`,
		};
	}

	function atomFeed(): string {
		const entries = releases
			.map(
				(release) =>
					`<entry><id>tag:github.com,2008:Repository/1/${release.tag}</id><updated>2026-10-19T00:00:00Z</updated><link rel="alternate" type="text/html" href="${url}${repoPath}/releases/tag/${release.tag}"/><title>${release.tag}</title><content type="html">Notes for ${release.tag}</content></entry>`,
			)
			.join("");
		return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-US"><id>tag:github.com,2008:${repoPath}/releases</id><title>Release notes</title>${entries}</feed>`;
	}

	function sendFile(
		request: IncomingMessage,
		response: ServerResponse,
		asset: Asset,
	): number {
		const content = readFileSync(asset.file);
		const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
		response.setHeader("accept-ranges", "bytes");
		response.setHeader("content-type", "application/octet-stream");
		let body = content;
		if (range !== null) {
			const start = Number(range[1]);
			const end = range[2] === "" ? content.length - 1 : Number(range[2]);
			body = content.subarray(start, end + 1);
			response.statusCode = 206;
			response.setHeader(
				"content-range",
				`bytes ${start}-${start + body.length - 1}/${content.length}`,
			);
		}
		response.setHeader("content-length", body.length);
		response.end(request.method === "HEAD" ? undefined : body);
		served.set(asset.name, (served.get(asset.name) ?? 0) + body.length);
		return body.length;
	}

	function answer(
		request: IncomingMessage,
		response: ServerResponse,
	): { status: number; bytes: number } {
		const pathname = new URL(request.url ?? "/", url).pathname;
		const json = (status: number, body: unknown) => {
			response.statusCode = status;
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify(body));
			return { status, bytes: 0 };
		};
		const notFound = () => json(404, { message: "Not Found" });
		const isPrivate = options.token !== undefined;
		if (pathname.startsWith("/__storage/")) {
			const asset = assets.find(
				(candidate) =>
					String(candidate.id) === pathname.slice("/__storage/".length),
			);
			if (asset === undefined) {
				return notFound();
			}
			if (request.headers.authorization !== undefined) {
				return json(400, {
					message: "Only one auth mechanism allowed",
				});
			}
			return { status: 200, bytes: sendFile(request, response, asset) };
		}
		if (isPrivate && !authorized(request)) {
			return notFound();
		}
		if (pathname === `${apiPath}/releases`) {
			const query = new URL(request.url ?? "/", url).searchParams;
			const perPage = Number(query.get("per_page") ?? 30);
			const start = (Number(query.get("page") ?? 1) - 1) * perPage;
			return json(200, releases.slice(start, start + perPage).map(releaseJson));
		}
		if (pathname === `${apiPath}/releases/latest`) {
			const latest = releases.find((release) => !release.prerelease);
			return latest === undefined ? notFound() : json(200, releaseJson(latest));
		}
		const assetMatch = new RegExp(`^${apiPath}/releases/assets/(\\d+)$`).exec(
			pathname,
		);
		if (assetMatch !== null) {
			const asset = assets.find(
				(candidate) => String(candidate.id) === assetMatch[1],
			);
			if (asset === undefined) {
				return notFound();
			}
			if ((request.headers.accept ?? "").includes("application/octet-stream")) {
				response.statusCode = 302;
				response.setHeader(
					"location",
					`${storageUrl}/__storage/${asset.id}?signature=fake`,
				);
				response.end();
				return { status: 302, bytes: 0 };
			}
			return json(200, assetJson(asset));
		}
		if (pathname === `${repoPath}/releases.atom`) {
			response.setHeader("content-type", "application/atom+xml");
			response.end(atomFeed());
			return { status: 200, bytes: 0 };
		}
		const downloadMatch = new RegExp(
			`^${repoPath}/releases/download/([^/]+)/([^/]+)$`,
		).exec(pathname);
		if (downloadMatch !== null && !isPrivate) {
			const asset = assets.find(
				(candidate) =>
					candidate.release.tag ===
						decodeURIComponent(downloadMatch[1] ?? "") &&
					candidate.name === decodeURIComponent(downloadMatch[2] ?? ""),
			);
			if (asset !== undefined) {
				return { status: 200, bytes: sendFile(request, response, asset) };
			}
		}
		return notFound();
	}

	const handle = (request: IncomingMessage, response: ServerResponse) => {
		const { status, bytes } = answer(request, response);
		requests.push({
			path: request.url ?? "",
			status,
			range: request.headers.range,
			authorized: authorized(request),
			bytes,
		});
	};
	// Storage has an origin of its own, as GitHub's does, so a client drops the token on
	// the redirect to it.
	const servers = [createServer(handle), createServer(handle)];
	const [site, storage] = await Promise.all(
		servers.map(
			(server) =>
				new Promise<string>((resolve) =>
					server.listen(0, "127.0.0.1", () =>
						resolve(
							`http://127.0.0.1:${(server.address() as AddressInfo).port}`,
						),
					),
				),
		),
	);
	url = site ?? "";
	storageUrl = storage ?? "";
	return {
		url,
		requests,
		bytesServed: (name) => served.get(name) ?? 0,
		publish,
		close: async () => {
			await Promise.all(
				servers.map(
					(server) =>
						new Promise<void>((resolve) => {
							server.closeAllConnections();
							server.close(() => resolve());
						}),
				),
			);
		},
	};
}
