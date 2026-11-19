import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";

export interface HistorySearch {
	from?: string;
	to?: string;
	version?: string;
}

export interface Pair {
	from: string | null;
	to: string | null;
}

export function readHistorySearch(
	search: Record<string, unknown>,
): HistorySearch {
	const read = (key: string) =>
		typeof search[key] === "string" ? { [key]: search[key] } : {};
	return { ...read("from"), ...read("to"), ...read("version") };
}

function pairEnding(
	items: readonly NetworkVersion[],
	id: string | null | undefined,
): Pair | null {
	const shown = items.find((item) => item.version_id === id);
	if (shown === undefined) return null;
	const parent = items.find(
		(item) => item.version_id === shown.parent_version_id,
	);
	return parent === undefined
		? { from: null, to: shown.version_id }
		: { from: parent.version_id, to: shown.version_id };
}

// `from`/`to` win over `version`, and `version` over Current; an empty `from` or `to`
// is a cleared pick, while an id not in the list is ignored.
export function resolvePair(
	search: HistorySearch,
	items: readonly NetworkVersion[],
	current: string | null | undefined,
): Pair {
	const known = (id: string | undefined) =>
		id !== undefined && items.some((item) => item.version_id === id)
			? id
			: null;
	if (search.from !== undefined || search.to !== undefined) {
		const from = known(search.from);
		const to = known(search.to);
		if (from !== null || to !== null || (!search.from && !search.to)) {
			return from === to ? { from, to: null } : { from, to };
		}
	}
	const asked = pairEnding(items, search.version);
	if (asked !== null) return asked;
	const latest = pairEnding(items, current);
	return latest?.from == null ? { from: null, to: null } : latest;
}

export function pairSearch({ from, to }: Pair) {
	return { from: from ?? "", to: to ?? "" };
}

export function pickVersion(
	pair: Pair,
	oldest: string | null,
	id: string,
): Pair {
	if (pair.from === id) return { ...pair, from: null };
	if (pair.to === id) return { ...pair, to: null };
	if (pair.from === null) return { ...pair, from: id };
	if (pair.to === null) return { ...pair, to: id };
	return oldest === pair.to ? { ...pair, to: id } : { ...pair, from: id };
}
