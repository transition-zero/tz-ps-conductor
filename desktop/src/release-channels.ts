export const UPDATE_CHANNELS = ["stable", "rc", "beta", "nightly"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

// A nightly's number is its YYYYMMDD date.
const VERSION =
	/^v?(\d+)\.(\d+)\.(\d+)(?:-(nightly(?=\.\d{8}$)|beta|rc)\.(\d+))?$/;
// For one X.Y.Z, in the order PEP 440 gives the wheel's versions (dev, b, rc, release),
// as the backend's update check does.
const RANK: Record<UpdateChannel, number> = {
	nightly: 0,
	beta: 1,
	rc: 2,
	stable: 3,
};

/** Major, minor, patch, the channel's rank, then the pre-release's number or date. */
export type Order = readonly [number, number, number, number, number];

export interface GitHubRelease {
	readonly tag_name?: unknown;
	readonly draft?: unknown;
	readonly prerelease?: unknown;
	readonly html_url?: unknown;
	readonly assets?: readonly { readonly name?: unknown }[];
}

export function isUpdateChannel(value: unknown): value is UpdateChannel {
	return (UPDATE_CHANNELS as readonly unknown[]).includes(value);
}

export function channelOf(version: string): UpdateChannel | undefined {
	const match = VERSION.exec(version);
	return match === null ? undefined : ((match[4] as UpdateChannel) ?? "stable");
}

export function orderOf(version: string): Order | undefined {
	const match = VERSION.exec(version);
	if (match === null) {
		return undefined;
	}
	const [, major, minor, patch, label, number] = match;
	return [
		Number(major),
		Number(minor),
		Number(patch),
		RANK[(label as UpdateChannel | undefined) ?? "stable"],
		Number(number ?? 0),
	];
}

export function compare(left: Order, right: Order): number {
	for (let index = 0; index < left.length; index += 1) {
		const difference = (left[index] ?? 0) - (right[index] ?? 0);
		if (difference !== 0) {
			return difference;
		}
	}
	return 0;
}

/** The newest release a channel takes: its own pre-releases and the stable releases,
 * never a draft, nor a stable tag GitHub marks a pre-release. */
export function newestOnChannel<Release extends GitHubRelease>(
	releases: unknown,
	channel: UpdateChannel,
	accept: (release: Release) => boolean = () => true,
): { release: Release; tag: string; order: Order } | undefined {
	let newest: { release: Release; tag: string; order: Order } | undefined;
	for (const release of Array.isArray(releases)
		? (releases as Release[])
		: []) {
		const tag = release?.tag_name;
		if (typeof tag !== "string" || release.draft === true) {
			continue;
		}
		const order = orderOf(tag);
		const on = channelOf(tag);
		if (
			order === undefined ||
			(on !== channel && on !== "stable") ||
			(on === "stable" && release.prerelease === true) ||
			!accept(release)
		) {
			continue;
		}
		if (newest === undefined || compare(order, newest.order) > 0) {
			newest = { release, tag, order };
		}
	}
	return newest;
}
