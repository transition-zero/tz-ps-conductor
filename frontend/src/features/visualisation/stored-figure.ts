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
	/**
	 * Whether the write held no reader for a series or a measure the figure names, so the
	 * filling job still answers it. False for a figure no later pass changes.
	 */
	isFillable: boolean;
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
	const parsed = parse(held, figure);
	if (parsed === null || parsed.hash !== figure.hash) return null;
	const { hash: _hash, ...stored } = parsed;
	return stored;
}

type Parsed = StoredFigure & { hash: string };

/** A number this release can store and show: JSON carries no infinity or NaN. */
function isNumber(held: unknown): held is number {
	return typeof held === "number" && Number.isFinite(held);
}

const UNREADABLE = Symbol("a shape this release cannot read");

function parseRows(held: unknown): FigureRow[] | null | typeof UNREADABLE {
	if (held === null || held === undefined) return null;
	if (!Array.isArray(held)) return UNREADABLE;
	const rows: FigureRow[] = [];
	for (const row of held) {
		if (typeof row !== "object" || row === null) return UNREADABLE;
		const { key, value } = row as Record<string, unknown>;
		if (!isNumber(value)) return UNREADABLE;
		if (key !== null && key !== undefined && typeof key !== "string")
			return UNREADABLE;
		rows.push({ key: typeof key === "string" ? key : null, value });
	}
	return rows;
}

function parseOtherRows(held: unknown): OtherRows | null | typeof UNREADABLE {
	if (held === null || held === undefined) return null;
	if (typeof held !== "object") return UNREADABLE;
	const { count, value } = held as Record<string, unknown>;
	if (!Number.isInteger(count) || !isNumber(value)) return UNREADABLE;
	return { count: count as number, value };
}

function parse(held: string, figure: FigureDescription): Parsed | null {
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
		fillable,
	} = parsed as Record<string, unknown>;
	if (typeof hash !== "string" || !Number.isInteger(heldCells)) return null;
	if (value !== null && !isNumber(value)) return null;
	const rows = parseRows(held_rows);
	const otherRows = parseOtherRows(other_rows);
	// A grouped reader takes a figure with no rows for "the network holds none", so a shape
	// this release cannot read is absent rather than a figure that answers nothing.
	if (rows === UNREADABLE || otherRows === UNREADABLE) return null;
	// A grouped figure that answers a number carries the rows behind it, so one without
	// them is a shape this release did not write: absent, rather than a figure that
	// answers no capacity. A refused figure carries no value and no rows.
	if (figure.group_by !== null && value !== null && rows === null) return null;
	return {
		value,
		heldCells: heldCells as number,
		hash,
		rows,
		otherRows,
		isFillable: fillable === true,
	};
}
