import {
	type Compactor,
	type LayoutItem,
	moveElement,
	verticalCompactor,
} from "react-grid-layout";

const COLS = 12;

/** A card to lay out: one saved before cards had a cell has none. */
export type Sized = Omit<LayoutItem, "x" | "y"> & { x?: number; y?: number };

const overlaps = (a: LayoutItem, b: LayoutItem) =>
	a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * The cards with a cell keep it; the rest flow after them in order, as a CSS grid places
 * them, then all are packed upwards.
 */
export function arrange(cards: readonly Sized[]): LayoutItem[] {
	// A card made wider since its cell was saved is brought back inside the grid.
	const placed: LayoutItem[] = cards.flatMap((card) =>
		card.x === undefined || card.y === undefined
			? []
			: [{ ...card, x: Math.min(card.x, COLS - card.w), y: card.y }],
	);
	const hasCell = (card: Sized) => card.x !== undefined && card.y !== undefined;
	const last = cards.map(hasCell).lastIndexOf(true);
	// A card without a cell before one with a cell, such as a chart hidden when the others
	// were placed, goes after the card before it and pushes the rest down.
	let before: LayoutItem | undefined;
	cards.forEach((card, index) => {
		if (hasCell(card)) {
			before = placed.find((item) => item.i === card.i);
			return;
		}
		if (index > last) return;
		const w = Math.min(card.w, COLS);
		const right = before !== undefined && before.x + before.w + w <= COLS;
		const x = right && before ? before.x + before.w : 0;
		const y = before ? (right ? before.y : before.y + before.h) : 0;
		// Every card at or after the new one in reading order moves down by its height;
		// packing then closes the gaps.
		for (const each of placed)
			if (each.y > y || (each.y === y && each.x >= x)) each.y += card.h;
		const item = { ...card, w, x, y };
		placed.push(item);
		before = item;
	});
	let cursor = {
		x: 0,
		y: Math.max(0, ...placed.map((item) => item.y + item.h)),
	};
	for (const [index, card] of cards.entries()) {
		if (hasCell(card) || index < last) continue;
		const w = Math.min(card.w, COLS);
		for (let y = cursor.y; ; y++) {
			const from = y === cursor.y ? cursor.x : 0;
			const x = Array.from({ length: COLS - w + 1 }, (_, at) => at).find(
				(at) =>
					at >= from &&
					!placed.some((other) => overlaps({ ...card, w, x: at, y }, other)),
			);
			if (x === undefined) continue;
			placed.push({ ...card, w, x, y });
			cursor = { x: x + w, y };
			break;
		}
	}
	return [...verticalCompactor.compact(placed, COLS)];
}

const area = (item: LayoutItem) => item.w * item.h;

const overlapArea = (a: LayoutItem, b: LayoutItem) =>
	Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
	Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

const fits = (item: LayoutItem, others: readonly LayoutItem[]) =>
	item.x >= 0 &&
	item.x + item.w <= COLS &&
	!others.some((other) => other.i !== item.i && overlaps(item, other));

/**
 * Every card moved up as far as it goes, top first; one that overlaps another is pushed
 * below it. `first` wins a tie for a row, where react-grid-layout's packing goes by
 * column and can push the dragged card itself down.
 */
function packFirst(items: readonly LayoutItem[], first: string): LayoutItem[] {
	const placed: LayoutItem[] = [];
	const sorted = [...items].sort(
		(a, b) =>
			a.y - b.y || Number(b.i === first) - Number(a.i === first) || a.x - b.x,
	);
	for (const item of sorted) {
		const at = { ...item, x: Math.min(Math.max(0, item.x), COLS - item.w) };
		while (placed.some((other) => overlaps(at, other))) at.y++;
		while (at.y > 0 && fits({ ...at, y: at.y - 1 }, placed)) at.y--;
		placed.push(at);
	}
	return placed;
}

export interface Drag {
	id: string;
	start: readonly LayoutItem[];
}

/**
 * Vertical packing that swaps: while `drag()` names a card, the layout is rebuilt from the
 * drag's start with that card where the grid has put it. A card it covers by more than
 * half of the smaller of the two takes the dragged card's old cell, or failing that its
 * old row, when it fits there; any other it overlaps is pushed below it. react-grid-layout's
 * own vertical compactor never swaps: a card dropped on its neighbour pushes it down.
 */
export function swappingCompactor(drag: () => Drag | undefined): Compactor {
	return {
		type: "vertical",
		allowOverlap: false,
		compact(layout, cols) {
			const held = drag();
			const now = held && layout.find((item) => item.i === held.id);
			const from = held?.start.find((item) => item.i === held.id);
			if (!held || !now || !from)
				return verticalCompactor.compact(layout, cols);
			const moved = { ...from, x: now.x, y: now.y };
			const others = held.start
				.filter((item) => item.i !== held.id)
				.map((item) => ({ ...item }));
			const hit = others
				.filter((other) => overlaps(moved, other))
				.sort((a, b) => a.y - b.y);
			for (const other of hit) {
				const covered =
					overlapArea(moved, other) > Math.min(area(moved), area(other)) / 2;
				const rest = others.filter((each) => each !== other);
				const cell = (x: number) => ({ x, y: from.y });
				// The dragged card's old cell, or the nearest span of its row clear of it.
				const row = [
					from.x,
					...Array.from({ length: COLS - other.w + 1 }, (_, x) => x).sort(
						(a, b) => Math.abs(a - other.x) - Math.abs(b - other.x),
					),
				].map(cell);
				const swap =
					row.find((each) => fits({ ...other, ...each }, [moved, ...rest])) ??
					// Above the dragged card, which packing then puts below it.
					[cell(from.x)].find((each) => fits({ ...other, ...each }, rest));
				if (covered && swap) Object.assign(other, swap);
				else other.y = moved.y + moved.h;
			}
			return packFirst([moved, ...others], held.id);
		},
	};
}

export const readingOrder = (layout: readonly LayoutItem[]) =>
	[...layout].sort((a, b) => a.y - b.y || a.x - b.x);

/**
 * The layout with `id` one place later in reading order, or earlier: how the keyboard
 * moves a card. It swaps cells with its neighbour, or failing that takes the neighbour's
 * cell and pushes it on; only when neither gives exactly that reading order do all the
 * cards flow again in it. Packing upwards can still lift a card back past one it was
 * moved after, where a gap above lets it rise.
 */
export function stepCard(
	layout: readonly LayoutItem[],
	id: string,
	by: 1 | -1,
): LayoutItem[] {
	const order = readingOrder(layout);
	const at = order.findIndex((item) => item.i === id);
	const held = order[at];
	const other = order[at + by];
	if (!held || !other) return [...layout];
	const swapped = layout.map((item) =>
		item.i === held.i
			? { ...item, x: Math.min(other.x, COLS - item.w), y: other.y }
			: item.i === other.i
				? { ...item, x: Math.min(held.x, COLS - item.w), y: held.y }
				: item,
	);
	const copy = layout.map((item) => ({ ...item }));
	const moving = copy.find((item) => item.i === id) as LayoutItem;
	const pushed = moveElement(
		copy,
		moving,
		Math.min(other.x, COLS - held.w),
		other.y,
		true,
		false,
		"vertical",
		COLS,
	);
	const next = order.filter((item) => item.i !== id);
	next.splice(at + by, 0, held);
	const wanted = next.map((item) => item.i).join();
	const landed = [swapped, pushed]
		.map((each) => [...verticalCompactor.compact(each, COLS)])
		.find(
			(each) =>
				readingOrder(each)
					.map((item) => item.i)
					.join() === wanted,
		);
	if (landed) return landed;
	return arrange(next.map(({ x: _x, y: _y, ...item }) => item));
}
