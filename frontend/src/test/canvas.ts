// jsdom has no canvas. uPlot draws every line through a `Path2D`, so a stand-in that
// records the points a path visits lets a test read what was drawn.
export const CHAR_WIDTH = 6;

const paths: Array<{ x: number; y: number }[]> = [];
const strokes: unknown[] = [];
const labels: string[] = [];

class RecordingPath2D {
	points: { x: number; y: number }[] = [];

	constructor() {
		paths.push(this.points);
	}

	moveTo(x: number, y: number) {
		this.points.push({ x, y });
	}

	lineTo(x: number, y: number) {
		this.points.push({ x, y });
	}

	closePath() {}
	rect() {}
	arc() {}
}

const context = new Proxy(
	{},
	{
		get: (_target, name) =>
			name === "measureText"
				? (text: string) => ({ width: text.length * CHAR_WIDTH })
				: name === "fillText"
					? (text: string) => labels.push(text)
					: name === "canvas"
						? undefined
						: () => {},
		set: (_target, name, value) => {
			if (name === "strokeStyle") {
				strokes.push(value);
			}
			return true;
		},
	},
);

export function installCanvas() {
	HTMLCanvasElement.prototype.getContext = (() =>
		context) as unknown as HTMLCanvasElement["getContext"];
	globalThis.Path2D = RecordingPath2D as unknown as typeof Path2D;
}

export function forgetDrawnPaths() {
	paths.length = 0;
	strokes.length = 0;
	labels.length = 0;
}

export function drawnLabels(): string[] {
	return [...labels];
}

export function strokeColours(): unknown[] {
	return [...strokes];
}

// The points of the longest recorded path, which is the series' line.
export function drawnLine(): { x: number; y: number }[] {
	return paths.reduce(
		(longest, path) => (path.length > longest.length ? path : longest),
		[],
	);
}

// jsdom measures every element as zero; the chart and uPlot's cursor both read boxes.
export function stubChartBox(width: number, height: number) {
	const measured = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function () {
		return this.closest("[data-chart]") !== null ||
			this.classList.contains("u-over")
			? new DOMRect(0, 0, width, height)
			: measured.call(this);
	};
	return () => {
		Element.prototype.getBoundingClientRect = measured;
	};
}
