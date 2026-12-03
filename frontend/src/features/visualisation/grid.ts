import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { ChartCardCols } from "@tz-ps-conductor/sdk/generated/model";
import {
	CARD_GAP,
	CARD_ROW,
	GRID_HALVES,
	GRID_SINGLE,
} from "@/features/visualisation/constants";

/** The widths a card may take, in twelfths: the grid, the resize snap and the Width menu read these. */
export const CARD_WIDTHS: readonly ChartCardCols[] = [3, 4, 6, 8, 9, 12];

const WIDTH_NAMES: Record<ChartCardCols, MessageDescriptor> = {
	3: msg`1/4`,
	4: msg`1/3`,
	6: msg`1/2`,
	8: msg`2/3`,
	9: msg`3/4`,
	12: msg`Full`,
};

export const widthName = (i18n: I18n, cols: ChartCardCols) =>
	i18n._(WIDTH_NAMES[cols]);

export const cardHeight = (rows: number) =>
	rows * CARD_ROW + (rows - 1) * CARD_GAP;

/** A card's width in pixels on a grid `grid` pixels wide. */
export const cardWidth = (cols: number, grid: number) =>
	((grid - 11 * CARD_GAP) / 12) * cols + (cols - 1) * CARD_GAP;

/** The CSS width of a card `cols` twelfths wide. */
export const cardWidthStyle = (cols: number) =>
	`calc((100% - ${11 * CARD_GAP}px) / 12 * ${cols} + ${(cols - 1) * CARD_GAP}px)`;

/**
 * The width a card is drawn at on a grid `grid` pixels wide: full on a narrow one, half
 * or full on a middling one, and its own above that. The stored width never changes.
 */
export function drawnCols(cols: ChartCardCols, grid: number): ChartCardCols {
	if (grid < GRID_SINGLE) return 12;
	if (grid < GRID_HALVES) return cols <= 6 ? 6 : 12;
	return cols;
}

/**
 * The nearest of the six widths to `width` pixels, on a grid `grid` pixels wide, that is
 * no wider than `room`.
 */
export function snapCols(
	width: number,
	grid: number,
	room = grid,
): ChartCardCols {
	const fits = CARD_WIDTHS.filter(
		(cols) => cardWidth(cols, grid) <= room + 0.5,
	);
	let best: ChartCardCols = fits.at(-1) ?? 3;
	for (const cols of fits)
		if (
			Math.abs(cardWidth(cols, grid) - width) <
			Math.abs(cardWidth(best, grid) - width)
		)
			best = cols;
	return best;
}

/** The whole number of rows nearest to `height` pixels, never under `least`. */
export const snapRows = (height: number, least: number) =>
	Math.max(least, Math.round((height + CARD_GAP) / (CARD_ROW + CARD_GAP)));

/** The fewest rows that hold `height` pixels, never under `least`. */
export const rowsFor = (height: number, least: number) =>
	Math.max(least, Math.ceil((height + CARD_GAP) / (CARD_ROW + CARD_GAP)));

/**
 * The charts added in this browser that have not yet drawn their data, which are fitted
 * to it the first time they do.
 *
 * shortcut: held in memory, so a reload before the first draw leaves a chart at its
 * starting size; keep it on the card if that matters.
 */
export const unfitted = new Set<string>();
