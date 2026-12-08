import { beforeEach, expect, onTestFinished, test } from "vitest";
import { ChartPanel } from "@/components/chart";
import { measureTextIn } from "@/components/chart/renderer-tanstack-definitions";
import { WIND } from "@/components/chart/testing";
import { useMeasureText } from "@/components/chart/use-measure-text";
import { act, renderWithQuery as render, renderHook } from "@/test/render";

// jsdom has no canvas. This one paints each character 7px wide, centred, 7px tall above
// its baseline and 3px below where it has a g. The module keeps the first context it is
// given, so a test changes what it measures through `bounds`.
let bounds = (text: string) => ({
	actualBoundingBoxLeft: 3.5 * text.length,
	actualBoundingBoxRight: 3.5 * text.length,
	actualBoundingBoxAscent: 7,
	actualBoundingBoxDescent: text.includes("g") ? 3 : 0,
	width: 7 * text.length,
});

beforeEach(() => {
	const context = {
		font: "",
		letterSpacing: "",
		textAlign: "",
		measureText: (text: string) => bounds(text),
	};
	const getContext = HTMLCanvasElement.prototype.getContext;
	HTMLCanvasElement.prototype.getContext = (() =>
		context) as unknown as typeof getContext;
	Object.defineProperty(window, "CanvasRenderingContext2D", {
		configurable: true,
		value: class {},
	});
	onTestFinished(() => {
		HTMLCanvasElement.prototype.getContext = getContext;
		delete (window as { CanvasRenderingContext2D?: unknown })
			.CanvasRenderingContext2D;
	});
});

function element() {
	const div = document.createElement("div");
	document.body.append(div);
	onTestFinished(() => div.remove());
	return div;
}

test("text is measured by its painted bounds, centred", () => {
	// Act
	const size = measureTextIn(element())("Wind", 11);

	// Assert
	expect(size).toEqual({ width: 28, height: 7, left: 14 });
});

test("text whose painted bounds are not finite is measured by its advance, at its font size", () => {
	// Arrange
	bounds = (text) => ({
		actualBoundingBoxLeft: Number.NaN,
		actualBoundingBoxRight: Number.NaN,
		actualBoundingBoxAscent: Number.NaN,
		actualBoundingBoxDescent: Number.NaN,
		width: 6 * text.length,
	});

	// Act
	const size = measureTextIn(element())("Gas", 10);

	// Assert
	expect(size).toEqual({ width: 18, height: 10, left: 9 });
});

test("a web font that loads replaces the measure", () => {
	// Arrange
	const fonts = new EventTarget();
	Object.defineProperty(document, "fonts", {
		configurable: true,
		value: fonts,
	});
	onTestFinished(() => {
		delete (document as { fonts?: unknown }).fonts;
	});
	const { result } = renderHook(() => useMeasureText());
	act(() => result.current[1](element()));
	const before = result.current[0];

	// Act
	act(() => {
		fonts.dispatchEvent(new Event("loadingdone"));
	});

	// Assert
	expect(result.current[0]).not.toBe(before);
});

test("slanted labels are spaced by their painted height, not a line's", () => {
	// Arrange
	bounds = (text) => ({
		actualBoundingBoxLeft: 3.5 * text.length,
		actualBoundingBoxRight: 3.5 * text.length,
		actualBoundingBoxAscent: 7,
		actualBoundingBoxDescent: text.includes("g") ? 3 : 0,
		width: 7 * text.length,
	});
	const names = Array.from({ length: 25 }, (_, index) => `GB${index}`);

	// Act
	const { container } = render(
		<ChartPanel
			type="column"
			title="Capacity"
			unit="MW"
			width={487}
			height={354}
			positions={{ kind: "groups", names }}
			entries={[
				{
					...WIND,
					values: names.map((_, index) => index + 1),
					negative: names.map(() => 0),
				},
			]}
		/>,
	);

	// Assert
	// Bars 16.9px apart: these 7px labels need (7 + 4) / √½ = 15.6px; "Hg", 10px tall, 19.8px.
	const slanted = [...container.querySelectorAll("text")].filter((text) =>
		text.getAttribute("transform")?.startsWith("rotate(-45"),
	);
	expect(slanted).toHaveLength(names.length);
});
