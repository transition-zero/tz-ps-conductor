import type { OutgoingHttpHeaders, RequestOptions } from "node:http";
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { PrivateGitHubProvider } from "electron-updater/out/providers/PrivateGitHubProvider.js";
import {
	channelOf,
	type GitHubRelease,
	newestOnChannel,
	type UpdateChannel,
} from "./release-channels.ts";

/** The sentence in the message of the error a check ends in when the channel holds no
 * release. */
export function noReleaseOnChannel(
	owner: string,
	repo: string,
	channel: UpdateChannel,
): string {
	return `${owner}/${repo} holds no release on the ${channel} channel`;
}

/** The options the app passes to `setFeedURL`, which electron-updater hands to the
 * provider's constructor. */
export interface ChannelFeedOptions {
	readonly provider: "custom";
	readonly updateProvider: ChannelProviderClass;
	readonly owner: string;
	readonly repo: string;
	readonly updateChannel: UpdateChannel;
	readonly token?: string;
	readonly host?: string;
	readonly protocol?: "http" | "https";
}

export type ChannelProviderClass =
	| typeof PublicChannelProvider
	| typeof PrivateChannelProvider;

// builder-util-runtime's CancellationToken, which is electron-updater's dependency, not ours.
type Cancellation = unknown;
type Request = (
	url: URL,
	headers: OutgoingHttpHeaders | null | undefined,
	cancellationToken: Cancellation,
) => Promise<string | null>;

/** electron-updater's GitHub providers ask for `…/releases/latest` once the updater
 * allows no pre-release. Each provider here answers that request itself, with the
 * newest release on the app's channel from GitHub's list, and leaves electron-updater
 * to read its update metadata and download it. Without this, the private provider takes
 * the first pre-release of any label, and the public one never offers a pre-release
 * channel its stable release.
 *
 * Both providers ask for latest*.yml, but a pre-release's own metadata is named for its
 * label (rc.yml, beta-linux.yml): each provider points the request there. Only a nightly
 * also carries latest*.yml copies, for apps that predate these providers. */
async function pickRelease(
	request: Request,
	listUrl: URL,
	options: ChannelFeedOptions,
	headers: OutgoingHttpHeaders | null | undefined,
	cancellationToken: Cancellation,
): Promise<{ release: GitHubRelease; label: UpdateChannel }> {
	const releases: unknown[] = [];
	for (let page = 1; page <= MAX_PAGES; page += 1) {
		const url = new URL(listUrl);
		url.searchParams.set("page", String(page));
		const listed: unknown = JSON.parse(
			(await request(url, headers, cancellationToken)) ?? "[]",
		);
		if (!Array.isArray(listed)) {
			break;
		}
		releases.push(...listed);
		if (listed.length < PAGE_SIZE) {
			break;
		}
	}
	const newest = newestOnChannel(releases, options.updateChannel);
	if (newest === undefined) {
		throw new Error(
			noReleaseOnChannel(options.owner, options.repo, options.updateChannel),
		);
	}
	return {
		release: newest.release,
		label: channelOf(newest.tag) ?? "stable",
	};
}

// GitHub's largest page of releases.
const PAGE_SIZE = 100;
// A bound on a feed that answers every page in full.
const MAX_PAGES = 10;

const LATEST_METADATA = /^latest((?:-[^/]*)?\.yml)$/;

/** The file a release's own metadata is named for its label: `latest-linux.yml` is
 * `rc-linux.yml` in a release candidate. */
function metadataName(name: string, label: UpdateChannel): string | undefined {
	const match = LATEST_METADATA.exec(name);
	return match === null || label === "stable"
		? undefined
		: `${label}${match[1]}`;
}

export class PublicChannelProvider extends GitHubProvider {
	readonly #feed: ChannelFeedOptions;
	#label: UpdateChannel = "stable";

	constructor(...args: ConstructorParameters<typeof GitHubProvider>) {
		super(...args);
		this.#feed = args[0] as unknown as ChannelFeedOptions;
	}

	protected override async httpRequest(
		url: URL,
		headers?: OutgoingHttpHeaders | null,
		cancellationToken?: Cancellation,
	): Promise<string | null> {
		if (!url.pathname.endsWith("/releases/latest")) {
			return super.httpRequest(url, headers, cancellationToken as never);
		}
		const { release, label } = await pickRelease(
			(url, headers, token) => super.httpRequest(url, headers, token as never),
			releasesUrl(this.#feed, this.baseApiUrl, (path) =>
				this.computeGithubBasePath(path),
			),
			this.#feed,
			headers,
			cancellationToken,
		);
		this.#label = label;
		return JSON.stringify(release);
	}

	/** The public provider reads the metadata from `…/releases/download/<tag>/<name>`. */
	protected override createRequestOptions(
		url: URL,
		headers?: OutgoingHttpHeaders | null,
	): RequestOptions {
		const directory = url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
		const name = metadataName(
			url.pathname.slice(directory.length),
			this.#label,
		);
		if (name === undefined || !directory.includes("/releases/download/")) {
			return super.createRequestOptions(url, headers);
		}
		const renamed = new URL(url);
		renamed.pathname = directory + name;
		return super.createRequestOptions(renamed, headers);
	}
}

export class PrivateChannelProvider extends PrivateGitHubProvider {
	readonly #feed: ChannelFeedOptions;

	constructor(
		options: ConstructorParameters<typeof PrivateGitHubProvider>[0],
		updater: ConstructorParameters<typeof PrivateGitHubProvider>[1],
		runtimeOptions: ConstructorParameters<typeof PrivateGitHubProvider>[3],
	) {
		const feed = options as unknown as ChannelFeedOptions;
		super(options, updater, feed.token ?? "", runtimeOptions);
		this.#feed = feed;
	}

	/** The private provider reads the metadata from the release's asset named
	 * latest*.yml, so the label's own asset stands under that name. */
	protected override async httpRequest(
		url: URL,
		headers?: OutgoingHttpHeaders | null,
		cancellationToken?: Cancellation,
	): Promise<string | null> {
		if (!url.pathname.endsWith("/releases/latest")) {
			return super.httpRequest(url, headers, cancellationToken as never);
		}
		const { release, label } = await pickRelease(
			(url, headers, token) => super.httpRequest(url, headers, token as never),
			releasesUrl(this.#feed, this.baseApiUrl, (path) =>
				this.computeGithubBasePath(path),
			),
			this.#feed,
			headers,
			cancellationToken,
		);
		if (label === "stable") {
			return JSON.stringify(release);
		}
		const own = new RegExp(`^${label}((?:-[^/]*)?\\.yml)$`);
		const assets = (release.assets ?? [])
			.filter(
				(asset) =>
					typeof asset.name !== "string" || !LATEST_METADATA.test(asset.name),
			)
			.map((asset) =>
				typeof asset.name === "string" && own.test(asset.name)
					? { ...asset, name: asset.name.replace(own, "latest$1") }
					: asset,
			);
		return JSON.stringify({ ...release, assets });
	}
}

function releasesUrl(
	feed: ChannelFeedOptions,
	apiUrl: URL,
	basePath: (path: string) => string,
): URL {
	const url = new URL(
		basePath(`/repos/${feed.owner}/${feed.repo}/releases`),
		apiUrl,
	);
	url.searchParams.set("per_page", String(PAGE_SIZE));
	return url;
}
