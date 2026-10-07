import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";

export interface HistoryRow {
	version: NetworkVersion;
	lane: number;
	above: number[];
	below: number[];
	/** Lanes that end in this row's node, drawn as a diagonal into it. */
	joining: number[];
	parentNumber: number | undefined;
	current: boolean;
	overtaken: boolean;
}

export interface History {
	rows: HistoryRow[];
	laneCount: number;
}

function newestFirst(a: NetworkVersion, b: NetworkVersion): number {
	return (
		Date.parse(b.created_at) - Date.parse(a.created_at) ||
		b.version_number - a.version_number
	);
}

function activeLanes(lanes: (string | null)[]): number[] {
	return lanes.flatMap((id, lane) => (id === null ? [] : [lane]));
}

// Each lane waits for the version its line leads to, as `git log --graph` does.
export function buildHistory(
	versions: NetworkVersion[],
	currentId: string | null | undefined,
): History {
	const byId = new Map(versions.map((item) => [item.version_id, item]));
	const currentLine = new Set<string>();
	for (
		let at = byId.get(currentId ?? "");
		at !== undefined && !currentLine.has(at.version_id);
		at = byId.get(at.parent_version_id ?? "")
	) {
		currentLine.add(at.version_id);
	}

	const lanes: (string | null)[] = [];
	let laneCount = 1;
	const rows = [...versions]
		.reverse()
		.sort(newestFirst)
		.map((version): HistoryRow => {
			const waiting = activeLanes(lanes).filter(
				(lane) => lanes[lane] === version.version_id,
			);
			let lane = waiting[0] ?? lanes.indexOf(null);
			if (lane === -1) {
				lane = lanes.length;
			}
			const above = activeLanes(lanes).filter(
				(other) => !waiting.includes(other) || other === lane,
			);
			for (const other of waiting) {
				lanes[other] = null;
			}
			const parent = version.parent_version_id ?? null;
			lanes[lane] = parent !== null && byId.has(parent) ? parent : null;
			while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
				lanes.pop();
			}
			laneCount = Math.max(laneCount, lane + 1, lanes.length);
			return {
				version,
				lane,
				above,
				below: activeLanes(lanes),
				joining: waiting.filter((other) => other !== lane),
				parentNumber: byId.get(parent ?? "")?.version_number,
				current: version.version_id === currentId,
				overtaken:
					currentLine.size > 0 &&
					version.authoring_run_id != null &&
					!currentLine.has(version.version_id),
			};
		});
	return { rows, laneCount };
}

// A git warehouse names a version by its commit sha; a file-backed one keeps a
// single version under a write token, with no parent.
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function keepsOnlyCurrent(versions: NetworkVersion[]): boolean {
	const [only, ...rest] = versions;
	return (
		only !== undefined &&
		rest.length === 0 &&
		only.parent_version_id == null &&
		!COMMIT_SHA.test(only.version_id)
	);
}
