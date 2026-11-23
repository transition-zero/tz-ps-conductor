const KEY = "conductor:palette-recent";
const KEPT = 3;

export type RecentNetwork = { project: string; name: string };

const same = (a: RecentNetwork, b: RecentNetwork) =>
	a.project === b.project && a.name === b.name;

function parse(stored: string | null): RecentNetwork[] {
	try {
		const parsed: unknown = JSON.parse(stored ?? "[]");
		return Array.isArray(parsed)
			? parsed
					.filter(
						(entry): entry is RecentNetwork =>
							typeof entry?.project === "string" &&
							typeof entry?.name === "string",
					)
					.map(({ project, name }) => ({ project, name }))
					.filter(
						(entry, at, entries) =>
							entries.findIndex((each) => same(each, entry)) === at,
					)
			: [];
	} catch {
		return [];
	}
}

// A storage that throws on read (a private window, blocked site data) is never written.
function update(change: (entries: RecentNetwork[]) => RecentNetwork[]) {
	try {
		const entries = parse(localStorage.getItem(KEY));
		localStorage.setItem(KEY, JSON.stringify(change(entries).slice(0, KEPT)));
	} catch {}
}

/** The networks this browser opened last, most recent first; none while storage throws. */
export function readRecentNetworks(): RecentNetwork[] {
	try {
		return parse(localStorage.getItem(KEY)).slice(0, KEPT);
	} catch {
		return [];
	}
}

export function rememberNetwork(network: RecentNetwork) {
	update((entries) => [
		network,
		...entries.filter((entry) => !same(network, entry)),
	]);
}

export function forgetNetworks(gone: readonly RecentNetwork[]) {
	update((entries) =>
		entries.filter((entry) => !gone.some((each) => same(each, entry))),
	);
}
