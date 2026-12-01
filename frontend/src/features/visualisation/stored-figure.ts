import type {
	FigureDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";

/**
 * One figure as the version's metadata holds it: the number the write that produced the
 * data worked out, and how many cells it read.
 */
export type StoredFigure = {
	/** Null for a figure the write and the filling job could not work out. */
	value: number | null;
	/** 0 with a value of 0 is an empty sum, which is not a number the network holds. */
	heldCells: number;
	/** Null for a figure that answers one number rather than a row for each key value. */
	rows: FigureRow[] | null;
	/** What the stored row cap dropped, or null where it dropped none. */
	otherRows: OtherRows | null;
};

/** One row of a grouped figure. A key of null is a group the key read nothing for. */
export type FigureRow = { key: string | null; value: number };

export type OtherRows = { count: number; value: number };

/**
 * What the version holds for this figure, or null where it holds nothing this release
 * would read: no entry, an entry another release wrote, or one worked out from an
 * expression this release has moved.
 */
export function findStoredFigure(
	network: Network,
	figure: FigureDescription,
): StoredFigure | null {
	const held = network.metadata?.[`figure:${figure.name}`];
	if (typeof held !== "string") return null;
	const parsed = parse(held);
	if (parsed === null || parsed.hash !== figure.hash) return null;
	const { hash: _hash, ...stored } = parsed;
	return stored;
}

/** The figure's number, or null where it has none to show. */
export function readFigureNumber(stored: StoredFigure): number | null {
	return stored.heldCells === 0 ? null : stored.value;
}

type Parsed = StoredFigure & { hash: string };

function parseRows(held: unknown): FigureRow[] | null {
	if (!Array.isArray(held)) return null;
	const rows: FigureRow[] = [];
	for (const row of held) {
		if (typeof row !== "object" || row === null) return null;
		const { key, value } = row as Record<string, unknown>;
		if (typeof value !== "number") return null;
		rows.push({ key: typeof key === "string" ? key : null, value });
	}
	return rows;
}

function parseOtherRows(held: unknown): OtherRows | null {
	if (typeof held !== "object" || held === null) return null;
	const { count, value } = held as Record<string, unknown>;
	if (typeof count !== "number" || typeof value !== "number") return null;
	return { count, value };
}

function parse(held: string): Parsed | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(held);
	} catch {
		// A metadata key of this shape that no release of ours wrote: read it as absent.
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const {
		value,
		held_cells: heldCells,
		hash,
		rows: held_rows,
		other_rows,
	} = parsed as Record<string, unknown>;
	if (typeof hash !== "string" || typeof heldCells !== "number") return null;
	if (value !== null && typeof value !== "number") return null;
	const rows = parseRows(held_rows);
	return {
		value,
		heldCells,
		hash,
		rows,
		otherRows: parseOtherRows(other_rows),
	};
}
