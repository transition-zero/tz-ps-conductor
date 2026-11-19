import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { SHOWN_IN_HISTORY } from "./latest-run";

export type Lane = 0 | 1;

export type HistoryEntry =
	| {
			kind: "current";
			version: NetworkVersion | undefined;
			/** The run that wrote the current version, folded into its entry. */
			run: Run | undefined;
	  }
	| { kind: "version"; version: NetworkVersion }
	| { kind: "run"; run: Run };

export interface HistoryRow {
	entry: HistoryEntry;
	lane: Lane;
	above: Lane[];
	below: Lane[];
	/** A side branch ends in this row's lane-0 dot. */
	joins: boolean;
	/** The parent, when it is not the next entry down this entry's lane. */
	from: string | undefined;
	/** On a side branch, the current-line version it left from. */
	branchFrom: string | undefined;
}

export interface HistoryLayout {
	rows: HistoryRow[];
	laneCount: 1 | 2;
	current: NetworkVersion | undefined;
	parent: string | undefined;
}

export function shortRunId(runId: string): string {
	return runId.slice(0, 8);
}

function newestFirst(a: string, b: string): number {
	return Date.parse(b) - Date.parse(a);
}

// Stored times are whole seconds, so two saves often share one. A later version has
// the higher number, and a run is newer than the version it ran on.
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

// A results version is shown by its run's entry, so it is named by its run.
function versionLabel(version: NetworkVersion): string {
	return version.authoring_run_id == null
		? `v${version.version_number}`
		: `run ${shortRunId(version.authoring_run_id)}`;
}

// The current entry keeps one key, so its version queries are not mounted afresh when
// the listing settles: a fresh mount refetches a failed listing, in a loop.
export function entryKey(entry: HistoryEntry): string {
	return entry.kind === "current"
		? "current"
		: entry.kind === "run"
			? `run-${entry.run.id}`
			: `version-${entry.version.version_id}`;
}

export function layoutHistory(
	versions: readonly NetworkVersion[],
	runs: readonly Run[],
	currentId: string | null | undefined,
): HistoryLayout {
	const byId = new Map(
		versions.map((version) => [version.version_id, version]),
	);
	const runsById = new Map(runs.map((run) => [run.id, run]));
	const parentOf = parentFinder(versions);
	const current = byId.get(currentId ?? "");
	const foldedRun = runsById.get(current?.authoring_run_id ?? "");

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

	// The entry a version is drawn as: undefined when it is not listed, null when it is
	// listed but has no entry, as a results version whose run is not among the runs read.
	const nodeOf = (id: string | undefined): string | null | undefined => {
		const version = byId.get(id ?? "");
		if (version === undefined) {
			return undefined;
		}
		if (version.version_id === currentId) {
			return "current";
		}
		if (version.authoring_run_id == null) {
			return `version-${version.version_id}`;
		}
		const run = runsById.get(version.authoring_run_id);
		return run === undefined ? null : `run-${run.id}`;
	};
	const targetOf = (entry: HistoryEntry): string | undefined =>
		entry.kind === "run"
			? (entry.run.network?.version_id ?? undefined)
			: entry.version === undefined
				? undefined
				: parentOf(entry.version);
	const laneOf = (entry: HistoryEntry): Lane =>
		entry.kind === "current"
			? 0
			: versionLane(
					entry.kind === "run"
						? entry.run.network?.version_id
						: entry.version.version_id,
				);

	const earlier = [
		...runs
			.filter((run) => run !== foldedRun)
			.map((run) => ({ at: run.submitted_at, entry: { kind: "run", run } })),
		...versions
			.filter(
				(version) =>
					version.version_id !== currentId && version.authoring_run_id == null,
			)
			.map((version) => ({
				at: version.created_at,
				entry: { kind: "version", version },
			})),
	] as { at: string; entry: HistoryEntry }[];
	const all: HistoryEntry[] = [
		{ kind: "current", version: current, run: foldedRun },
		...earlier
			.sort(
				(a, b) =>
					newestFirst(a.at, b.at) || sameSecond(b.entry) - sameSecond(a.entry),
			)
			.map(({ entry }) => entry),
	];

	const nextDown = new Map<string, string>();
	const lastInLane: [string | undefined, string | undefined] = [
		undefined,
		undefined,
	];
	// A run stands in this order only for the results version it wrote.
	const wroteVersion = new Set(
		versions.flatMap((version) => version.authoring_run_id ?? []),
	);
	for (const entry of all) {
		if (entry.kind === "run" && !wroteVersion.has(entry.run.id)) {
			continue;
		}
		const lane = laneOf(entry);
		const above = lastInLane[lane];
		if (above !== undefined) {
			nextDown.set(above, entryKey(entry));
		}
		lastInLane[lane] = entryKey(entry);
	}
	const fromLabel = (entry: HistoryEntry): string | undefined => {
		if (entry.kind === "run") {
			return undefined;
		}
		const parent = byId.get(targetOf(entry) ?? "");
		return parent === undefined ||
			nodeOf(parent.version_id) === nextDown.get(entryKey(entry))
			? undefined
			: versionLabel(parent);
	};
	const branchOrigin = (id: string | null | undefined): string | undefined => {
		const seen = new Set<string>();
		for (
			let at = byId.get(id ?? "");
			at !== undefined && !seen.has(at.version_id);
			at = byId.get(parentOf(at) ?? "")
		) {
			if (currentLine.has(at.version_id)) {
				return versionLabel(at);
			}
			seen.add(at.version_id);
		}
		return undefined;
	};

	const rows: HistoryRow[] = all.slice(0, SHOWN_IN_HISTORY + 1).map((entry) => {
		const lane = laneOf(entry);
		return {
			entry,
			lane,
			above: [],
			below: [],
			joins: false,
			from: fromLabel(entry),
			branchFrom:
				lane === 0
					? undefined
					: branchOrigin(
							entry.kind === "run"
								? entry.run.network?.version_id
								: entry.version?.version_id,
						),
		};
	});

	const rowOf = new Map(rows.map((row, index) => [entryKey(row.entry), index]));
	rows.forEach((row, index) => {
		const node = nodeOf(targetOf(row.entry));
		if (node === undefined) {
			return;
		}
		const end = (node === null ? undefined : rowOf.get(node)) ?? rows.length;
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
