import { onTestFinished } from "vitest";

// jsdom has no layout, so a chart under test measures its plot from this rectangle to
// turn a pointer's client position into a position on the chart, its overview strip as
// `width` wide, and its readout card as `readoutHeight` tall.
export function stubPlotRect(
	width: number,
	height: number,
	readoutHeight = 0,
): void {
	const measure = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		if (this.matches('[data-slot="chart-overview"]')) {
			return new DOMRect(0, 0, width, 34);
		}
		if (this instanceof SVGSVGElement) return new DOMRect(0, 0, width, height);
		if (this.matches('[data-slot="chart-readout"]')) {
			return new DOMRect(0, 0, 240, readoutHeight);
		}
		return measure.call(this);
	};
	onTestFinished(() => {
		Element.prototype.getBoundingClientRect = measure;
	});
}
