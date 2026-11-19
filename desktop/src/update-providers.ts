import type { OutgoingHttpHeaders } from "node:http";
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { PrivateGitHubProvider } from "electron-updater/out/providers/PrivateGitHubProvider.js";
import { newestOnChannel, type UpdateChannel } from "./release-channels.ts";

/** In the message of the error a check ends in when the channel holds no release. */
export const NO_RELEASE_ON_CHANNEL = "holds no release";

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
 * channel its stable release. */
async function answerLatest(
	request: Request,
	listUrl: URL,
	options: ChannelFeedOptions,
	url: URL,
	headers: OutgoingHttpHeaders | null | undefined,
	cancellationToken: Cancellation,
): Promise<string | null> {
	if (!url.pathname.endsWith("/releases/latest")) {
		return request(url, headers, cancellationToken);
	}
	const listed = await request(listUrl, headers, cancellationToken);
	const newest = newestOnChannel(
		JSON.parse(listed ?? "[]"),
		options.updateChannel,
	);
	if (newest === undefined) {
		throw new Error(
			`${options.owner}/${options.repo} ${NO_RELEASE_ON_CHANNEL} on the ${options.updateChannel} channel`,
		);
	}
	return JSON.stringify(newest.release);
}

export class PublicChannelProvider extends GitHubProvider {
	readonly #feed: ChannelFeedOptions;

	constructor(...args: ConstructorParameters<typeof GitHubProvider>) {
		super(...args);
		this.#feed = args[0] as unknown as ChannelFeedOptions;
	}

	protected override httpRequest(
		url: URL,
		headers?: OutgoingHttpHeaders | null,
		cancellationToken?: Cancellation,
	): Promise<string | null> {
		return answerLatest(
			(url, headers, token) => super.httpRequest(url, headers, token as never),
			releasesUrl(this.#feed, this.baseApiUrl, (path) =>
				this.computeGithubBasePath(path),
			),
			this.#feed,
			url,
			headers,
			cancellationToken,
		);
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

	protected override httpRequest(
		url: URL,
		headers?: OutgoingHttpHeaders | null,
		cancellationToken?: Cancellation,
	): Promise<string | null> {
		return answerLatest(
			(url, headers, token) => super.httpRequest(url, headers, token as never),
			releasesUrl(this.#feed, this.baseApiUrl, (path) =>
				this.computeGithubBasePath(path),
			),
			this.#feed,
			url,
			headers,
			cancellationToken,
		);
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
	url.searchParams.set("per_page", "100");
	return url;
}
