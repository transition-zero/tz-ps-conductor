import { onTestFinished } from "vitest";

// jsdom has no layout, so a chart under test measures its plot from this rectangle to
// turn a pointer's client position into a position on the chart.
export function stubPlotRect(width: number, height: number): void {
	const measure = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		return this instanceof SVGSVGElement
			? new DOMRect(0, 0, width, height)
			: measure.call(this);
	};
	onTestFinished(() => {
		Element.prototype.getBoundingClientRect = measure;
	});
}
