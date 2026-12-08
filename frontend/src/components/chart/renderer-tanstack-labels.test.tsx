import { expect, onTestFinished, test, vi } from "vitest";
import { ChartPanel } from "@/components/chart";
import { renderWithQuery as render, screen } from "@/test/render";

// jsdom has no canvas. This one paints each fill over the last at its alpha and reads
// back the result, which is all a tile label's colour needs. The panel keeps its
// context for the module's life, so this file is the only one that gives it one.
function stubCanvas() {
	let pixel = [255, 255, 255];
	const context = {
		fillStyle: "",
		globalAlpha: 1,
		font: "",
		clearRect: () => {
			pixel = [255, 255, 255];
		},
		fillRect() {
			const hex = /^#([\da-f]{6})$/i.exec(String(this.fillStyle))?.[1];
			if (!hex) return;
			const fill = [0, 2, 4].map((at) =>
				Number.parseInt(hex.slice(at, at + 2), 16),
			);
			pixel = pixel.map(
				(channel, index) =>
					channel * (1 - this.globalAlpha) +
					(fill[index] ?? 0) * this.globalAlpha,
			);
		},
		getImageData: () => ({ data: [...pixel, 255] }),
		measureText: (text: string) => ({ width: text.length * 7.2 }),
	};
	vi.stubGlobal("CanvasRenderingContext2D", class {});
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
		context as unknown as CanvasRenderingContext2D,
	);
	onTestFinished(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});
}

test("a treemap's label is black on a light tile and white on a dark one", () => {
	// Arrange
	stubCanvas();

	// Act
	render(
		<ChartPanel
			type="treemap"
			title="Capacity"
			entries={[
				{ label: "Solar", colour: "#ffd27a", values: [60], negative: [0] },
				{ label: "Coal", colour: "#1c1c1c", values: [40], negative: [0] },
			]}
			positions={{ kind: "groups", names: [""] }}
			unit="MW"
			width={600}
		/>,
	);

	// Assert
	const colour = (share: string) =>
		screen.getByText(share).parentElement?.style.color;
	expect(colour("60%")).toBe("rgb(0, 0, 0)");
	expect(colour("40%")).toBe("rgb(255, 255, 255)");
});
