import type { LayoutItem } from "react-grid-layout";
import { expect, test } from "vitest";
import {
	arrange,
	readingOrder,
	stepCard,
	swappingCompactor,
} from "@/features/visualisation/layout";

const at = (layout: readonly LayoutItem[]) =>
	Object.fromEntries(layout.map(({ i, x, y }) => [i, [x, y]]));
const ids = (layout: readonly LayoutItem[]) =>
	readingOrder(layout).map(({ i }) => i);

test("cards saved without a cell flow in order, as the CSS grid placed them", () => {
	expect(
		at(
			arrange([
				{ i: "a", w: 6, h: 4 },
				{ i: "b", w: 6, h: 2 },
				{ i: "c", w: 12, h: 2 },
				{ i: "d", w: 3, h: 2 },
			]),
		),
	).toEqual({ a: [0, 0], b: [6, 0], c: [0, 4], d: [0, 6] });
});

test("a card added to a laid-out dashboard goes below it", () => {
	expect(
		at(
			arrange([
				{ i: "a", w: 6, h: 4, x: 0, y: 0 },
				{ i: "new", w: 6, h: 2 },
			]),
		),
	).toEqual({ a: [0, 0], new: [0, 4] });
});

test("a card without a cell between cards with one goes after the card before it", () => {
	expect(
		at(
			arrange([
				{ i: "a", w: 6, h: 7, x: 0, y: 0 },
				{ i: "hidden", w: 6, h: 7 },
				{ i: "b", w: 6, h: 7, x: 6, y: 0 },
				{ i: "c", w: 6, h: 7, x: 0, y: 7 },
			]),
		),
	).toEqual({ a: [0, 0], hidden: [6, 0], b: [6, 7], c: [0, 7] });
});

test("a card without a cell before every card with one goes first", () => {
	expect(
		at(
			arrange([
				{ i: "hidden", w: 12, h: 2 },
				{ i: "a", w: 6, h: 4, x: 0, y: 0 },
			]),
		),
	).toEqual({ hidden: [0, 0], a: [0, 2] });
});

test("cards without a cell in a row keep their saved order", () => {
	expect(
		ids(
			arrange([
				{ i: "a", w: 12, h: 2, x: 0, y: 0 },
				{ i: "h1", w: 12, h: 2 },
				{ i: "h2", w: 12, h: 2 },
				{ i: "b", w: 12, h: 2, x: 0, y: 2 },
			]),
		),
	).toEqual(["a", "h1", "h2", "b"]);
});

test("a card made wider than its saved cell allows is brought back inside the grid", () => {
	expect(
		at(
			arrange([
				{ i: "a", w: 6, h: 2, x: 0, y: 0 },
				{ i: "wide", w: 12, h: 2, x: 6, y: 0 },
			]),
		),
	).toEqual({ a: [0, 0], wide: [0, 2] });
});

test("cards with a cell are packed upwards and never overlap", () => {
	expect(
		at(
			arrange([
				{ i: "a", w: 6, h: 2, x: 0, y: 3 },
				{ i: "b", w: 12, h: 2, x: 0, y: 3 },
			]),
		),
	).toEqual({ a: [0, 0], b: [0, 2] });
});

test("the keyboard moves a card one place along the reading order", () => {
	const start = arrange([
		{ i: "a", w: 3, h: 2 },
		{ i: "b", w: 9, h: 6 },
		{ i: "c", w: 6, h: 4 },
		{ i: "d", w: 6, h: 4 },
	]);
	const later = stepCard(start, "a", 1);
	expect(ids(later).indexOf("a")).toBe(1);
	expect(ids(stepCard(later, "a", 1)).indexOf("a")).toBe(2);
	expect(ids(stepCard(start, "c", -1)).indexOf("c")).toBe(1);
});

test("each step of the keyboard moves a card exactly one place, to either end", () => {
	let layout = arrange([
		{ i: "a", w: 3, h: 2 },
		{ i: "b", w: 9, h: 6 },
		{ i: "c", w: 6, h: 4 },
		{ i: "d", w: 4, h: 3 },
		{ i: "e", w: 12, h: 2 },
	]);
	for (let place = 1; place < 5; place++) {
		layout = stepCard(layout, "a", 1);
		expect(ids(layout).indexOf("a")).toBe(place);
	}
	for (let place = 3; place >= 0; place--) {
		layout = stepCard(layout, "a", -1);
		expect(ids(layout).indexOf("a")).toBe(place);
	}
});

test("a keyboard step keeps every other card in its order", () => {
	const start = arrange([
		{ i: "a", w: 3, h: 2 },
		{ i: "b", w: 6, h: 2 },
		{ i: "c", w: 3, h: 2 },
	]);
	expect(ids(stepCard(start, "b", -1))).toEqual(["b", "a", "c"]);
});

test("the keyboard leaves a card at either end where it is", () => {
	const start = arrange([
		{ i: "a", w: 6, h: 2 },
		{ i: "b", w: 6, h: 2 },
	]);
	expect(ids(stepCard(start, "a", -1))).toEqual(["a", "b"]);
	expect(ids(stepCard(start, "b", 1))).toEqual(["a", "b"]);
});

// The grid has put the dragged card at `x`, `y`; the compactor lays out the rest.
function dragTo(
	start: readonly LayoutItem[],
	id: string,
	x: number,
	y: number,
) {
	const compactor = swappingCompactor(() => ({ id, start }));
	return compactor.compact(
		start.map((item) => (item.i === id ? { ...item, x, y } : item)),
		12,
	);
}

test("a card dragged onto its neighbour in a row swaps with it", () => {
	const start = arrange([
		{ i: "a", w: 3, h: 2 },
		{ i: "b", w: 3, h: 2 },
		{ i: "wide", w: 6, h: 6 },
	]);
	expect(at(dragTo(start, "b", 0, 0))).toEqual({
		b: [0, 0],
		a: [3, 0],
		wide: [6, 0],
	});
});

test("a small card dragged down a column leaves the other column alone", () => {
	const start = arrange([
		{ i: "small", w: 3, h: 2 },
		{ i: "right", w: 9, h: 6 },
		{ i: "below", w: 3, h: 4 },
	]);
	expect(at(dragTo(start, "small", 0, 2))).toEqual({
		small: [0, 4],
		right: [3, 0],
		below: [0, 0],
	});
});

test("the dragged card keeps the row it is dragged to over a card on its left", () => {
	const start = arrange([
		{ i: "a", w: 6, h: 5 },
		{ i: "b", w: 6, h: 5 },
	]);
	expect(at(dragTo(start, "a", 5, 0))).toEqual({ a: [5, 0], b: [0, 5] });
});

test("a wide card swapped with a narrow one takes the free span of its old row", () => {
	const start = arrange([
		{ i: "wide", w: 9, h: 2 },
		{ i: "small", w: 3, h: 2 },
	]);
	expect(at(dragTo(start, "small", 0, 0))).toEqual({
		small: [0, 0],
		wide: [3, 0],
	});
});

test("a card that cannot take the dragged card's old cell moves along the row", () => {
	const start = arrange([
		{ i: "a", w: 3, h: 2 },
		{ i: "b", w: 6, h: 2 },
	]);
	expect(at(dragTo(start, "a", 3, 0))).toEqual({ a: [3, 0], b: [6, 0] });
});

test("nudging a card one row into a tall one does not reorder them", () => {
	const start = arrange([
		{ i: "a", w: 12, h: 2 },
		{ i: "tall", w: 12, h: 8 },
	]);
	expect(at(dragTo(start, "a", 0, 1))).toEqual({ a: [0, 0], tall: [0, 2] });
});

test("without a drag the compactor packs upwards and swaps nothing", () => {
	const compactor = swappingCompactor(() => undefined);
	expect(
		at(
			compactor.compact(
				[
					{ i: "a", x: 0, y: 4, w: 6, h: 2 },
					{ i: "b", x: 6, y: 9, w: 6, h: 2 },
				],
				12,
			),
		),
	).toEqual({ a: [0, 0], b: [6, 0] });
});
