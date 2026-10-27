import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { Run } from "#/sdk/generated/model/run";
import { SHOWN_IN_HISTORY } from "./latest-run";

export type Lane = 0 | 1;

export type HistoryEntry =
	| { kind: "current"; version: NetworkVersion | undefined }
	| { kind: "version"; version: NetworkVersion }
	| { kind: "run"; run: Run };

export interface HistoryRow {
	entry: HistoryEntry;
	lane: Lane;
	above: Lane[];
	below: Lane[];
	/** A side branch ends in this row's lane-0 dot. */
	joins: boolean;
	/** The parent's number, when the parent is not the next version down its lane. */
	from: number | undefined;
	/** On a side branch, the number of the current-line version it left from. */
	branchFrom: number | undefined;
}

export interface HistoryLayout {
	rows: HistoryRow[];
	laneCount: 1 | 2;
	current: NetworkVersion | undefined;
	parent: string | undefined;
}

function newestFirst(a: string, b: string): number {
	return Date.parse(b) - Date.parse(a);
}

// Stored times are whole seconds, so two saves often share one. A later version has
// the higher number, and a run is newer than the version it was made on.
function sameSecond(entry: HistoryEntry): number {
	return entry.kind === "run"
		? Number.MAX_SAFE_INTEGER
		: (entry.version?.version_number ?? 0);
}

// A version with no parent recorded takes the nearest lower number, as Compare always
// has; a true first version has none.
function parentFinder(versions: readonly NetworkVersion[]) {
	return (version: NetworkVersion): string | undefined => {
		if (version.parent_version_id != null) {
			return version.parent_version_id;
		}
		let nearest: NetworkVersion | undefined;
		for (const other of versions) {
			if (
				other.version_number < version.version_number &&
				(nearest === undefined || other.version_number > nearest.version_number)
			) {
				nearest = other;
			}
		}
		return nearest?.version_id;
	};
}

export function layoutHistory(
	versions: readonly NetworkVersion[],
	runs: readonly Run[],
	currentId: string | null | undefined,
): HistoryLayout {
	const byId = new Map(
		versions.map((version) => [version.version_id, version]),
	);
	const parentOf = parentFinder(versions);
	const current = byId.get(currentId ?? "");

	const currentLine = new Set<string>();
	for (
		let at = current;
		at !== undefined && !currentLine.has(at.version_id);
		at = byId.get(parentOf(at) ?? "")
	) {
		currentLine.add(at.version_id);
	}
	const versionLane = (id: string | null | undefined): Lane =>
		id == null || !byId.has(id) || currentLine.size === 0 || currentLine.has(id)
			? 0
			: 1;

	const nextDown = new Map<string, string>();
	const byLane: [NetworkVersion[], NetworkVersion[]] = [[], []];
	for (const version of [...versions].sort(
		(a, b) =>
			newestFirst(a.created_at, b.created_at) ||
			b.version_number - a.version_number,
	)) {
		const lane = byLane[versionLane(version.version_id)];
		const above = lane.at(-1);
		if (above !== undefined) {
			nextDown.set(above.version_id, version.version_id);
		}
		lane.push(version);
	}
	const fromNumber = (version: NetworkVersion): number | undefined => {
		const parent = parentOf(version);
		return parent === undefined || nextDown.get(version.version_id) === parent
			? undefined
			: byId.get(parent)?.version_number;
	};
	const branchOrigin = (id: string): number | undefined => {
		const seen = new Set<string>();
		for (
			let at = byId.get(id);
			at !== undefined && !seen.has(at.version_id);
			at = byId.get(parentOf(at) ?? "")
		) {
			if (currentLine.has(at.version_id)) {
				return at.version_number;
			}
			seen.add(at.version_id);
		}
		return undefined;
	};

	const earlier = [
		...runs.map((run) => ({
			at: run.submitted_at,
			entry: { kind: "run", run },
		})),
		...versions
			.filter((version) => version.version_id !== currentId)
			.map((version) => ({
				at: version.created_at,
				entry: { kind: "version", version },
			})),
	] as { at: string; entry: HistoryEntry }[];
	const entries: HistoryEntry[] = [
		{ kind: "current", version: current },
		...earlier
			.sort(
				(a, b) =>
					newestFirst(a.at, b.at) || sameSecond(b.entry) - sameSecond(a.entry),
			)
			.slice(0, SHOWN_IN_HISTORY)
			.map(({ entry }) => entry),
	];

	const versionOf = (entry: HistoryEntry): string | undefined =>
		entry.kind === "run"
			? (entry.run.network?.version_id ?? undefined)
			: entry.version?.version_id;
	const rows: HistoryRow[] = entries.map((entry) => {
		const id = versionOf(entry);
		const lane = entry.kind === "current" ? 0 : versionLane(id);
		return {
			entry,
			lane,
			above: [],
			below: [],
			joins: false,
			from:
				entry.kind !== "run" && entry.version !== undefined
					? fromNumber(entry.version)
					: undefined,
			branchFrom: lane === 1 && id !== undefined ? branchOrigin(id) : undefined,
		};
	});

	const rowOfVersion = new Map<string, number>();
	rows.forEach((row, index) => {
		if (row.entry.kind !== "run" && row.entry.version !== undefined) {
			rowOfVersion.set(row.entry.version.version_id, index);
		}
	});
	rows.forEach((row, index) => {
		const target =
			row.entry.kind === "run"
				? versionOf(row.entry)
				: row.entry.version === undefined
					? undefined
					: parentOf(row.entry.version);
		if (target === undefined || !byId.has(target)) {
			return;
		}
		const end = rowOfVersion.get(target) ?? rows.length;
		if (end <= index) {
			return;
		}
		const lane = row.lane;
		row.below.push(lane);
		for (const between of rows.slice(index + 1, end)) {
			between.above.push(lane);
			between.below.push(lane);
		}
		const reached = rows[end];
		if (reached?.lane === lane) {
			reached.above.push(lane);
		} else if (reached !== undefined) {
			reached.joins = true;
		}
	});

	return {
		rows,
		laneCount: rows.some((row) => row.lane === 1) ? 2 : 1,
		current,
		parent: current === undefined ? undefined : parentOf(current),
	};
}
