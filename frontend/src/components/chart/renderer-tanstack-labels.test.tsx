import { act, fireEvent, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { expect, onTestFinished, test, vi } from "vitest";
import { type ChartEntry, ChartPanel } from "@/components/chart";
import { stubPlotRect } from "@/components/chart/testing";
import { renderWithQuery as render, screen } from "@/test/render";

const SOLAR: ChartEntry = {
	label: "Solar",
	colour: "#ffd27a",
	values: [60],
	negative: [0],
};
const COAL: ChartEntry = {
	label: "Coal",
	colour: "#1c1c1c",
	values: [40],
	negative: [0],
};

// jsdom has no canvas. This one paints each fill over the last at its alpha and reads
// back the result, which is all a tile label's colour needs, and keeps the last fill
// style it could read, as a canvas does. The panel keeps its context for the module's
// life, so this file is the only one that gives it one.
function stubCanvas() {
	let pixel = [0, 0, 0];
	let fill = "#000000";
	const parse = (colour: string) => {
		const hex = /^#([\da-f]{6})([\da-f]{2})?$/i.exec(colour);
		if (hex?.[1])
			return [
				...[0, 2, 4].map((at) =>
					Number.parseInt(hex[1]?.slice(at, at + 2) ?? "", 16),
				),
				hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1,
			];
		const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(colour);
		return rgb && [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), 1];
	};
	const context = {
		font: "",
		globalAlpha: 1,
		get fillStyle() {
			return fill;
		},
		set fillStyle(colour: string) {
			if (parse(colour)) fill = colour;
		},
		clearRect: () => {
			pixel = [0, 0, 0];
		},
		fillRect() {
			const [r = 0, g = 0, b = 0, own = 1] = parse(fill) ?? [];
			const alpha = own * this.globalAlpha;
			pixel = pixel.map(
				(channel, index) =>
					channel * (1 - alpha) + ([r, g, b][index] ?? 0) * alpha,
			);
		},
		getImageData: () => ({ data: [...pixel, 255] }),
		measureText(text: string) {
			const size = Number(/(\d+)px/.exec(this.font)?.[1] ?? 12);
			return { width: text.length * 0.6 * size };
		},
	};
	vi.stubGlobal("CanvasRenderingContext2D", class {});
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
		context as unknown as CanvasRenderingContext2D,
	);
	onTestFinished(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		document.documentElement.classList.remove("dark");
	});
}

function renderTreemap(
	entries: ChartEntry[],
	backdrop = "#ffffff",
	fontSize = "12px",
) {
	return render(
		<div data-testid="backdrop" style={{ backgroundColor: backdrop, fontSize }}>
			<ChartPanel
				type="treemap"
				title="Capacity"
				entries={entries}
				positions={{ kind: "groups", names: [""] }}
				unit="MW"
				width={600}
			/>
		</div>,
	);
}

const label = (share: string) =>
	screen
		.queryAllByText(share)
		.find((text) => text.hasAttribute("data-export-text"))?.parentElement;

test("a treemap's label is black on a light tile and white on a dark one", () => {
	// Arrange
	stubCanvas();

	// Act
	renderTreemap([SOLAR, COAL]);

	// Assert
	expect(label("60%")?.style.color).toBe("rgb(0, 0, 0)");
	expect(label("40%")?.style.color).toBe("rgb(255, 255, 255)");
});

test("a translucent tile's label is chosen against the backdrop the chart sits on", () => {
	// Arrange
	stubCanvas();

	// Act
	renderTreemap(
		[
			{ ...SOLAR, colour: "#00000080" },
			{ ...COAL, colour: "#ffffff" },
		],
		"#000000",
	);

	// Assert
	expect(label("60%")?.style.color).toBe("rgb(255, 255, 255)");
});

test("a tile coloured like the canvas's first sentinel still gets a white label", () => {
	// Arrange
	stubCanvas();

	// Act
	renderTreemap([{ ...SOLAR, colour: "#010203" }, COAL]);

	// Assert
	expect(label("60%")?.style.color).toBe("rgb(255, 255, 255)");
});

test("a label takes the foreground colour where the canvas cannot read its tile's colour", () => {
	// Arrange
	stubCanvas();

	// Act
	renderTreemap([{ ...SOLAR, colour: "var(--missing)" }, COAL]);

	// Assert
	expect(label("60%")?.style.color).toBe("");
	expect(label("60%")).toHaveClass("text-foreground");
});

test("a translucent tile's label picks its colour again when the theme changes", async () => {
	// Arrange
	stubCanvas();
	renderTreemap([{ ...SOLAR, colour: "#00000080" }, COAL]);
	expect(label("60%")?.style.color).toBe("rgb(0, 0, 0)");

	// Act
	act(() => {
		screen.getByTestId("backdrop").style.backgroundColor = "#000000";
		document.documentElement.classList.add("dark");
	});

	// Assert
	await waitFor(() =>
		expect(label("60%")?.style.color).toBe("rgb(255, 255, 255)"),
	);
});

test("while one tile is hovered, another's label stays opaque and is chosen against its dimmed tile", () => {
	// Arrange
	stubCanvas();
	stubPlotRect(600, 280);
	const { container } = renderTreemap([SOLAR, COAL]);
	const solar = container.querySelector<SVGRectElement>(
		`rect[fill="${SOLAR.colour}"]`,
	);
	const svg = container.querySelector("svg");
	if (!solar || !svg) throw new Error("No tile drawn");

	// Act
	fireEvent.pointerMove(svg, {
		clientX: Number(solar.getAttribute("x")) + 10,
		clientY: Number(solar.getAttribute("y")) + 10,
	});

	// Assert
	expect(label("40%")?.style.color).toBe("rgb(0, 0, 0)");
	expect(label("40%")?.style.opacity).toBe("");
});

test.each([
	["12px", true],
	["24px", false],
])(
	"at a %s font, a narrow tile's share is labelled: %s",
	(fontSize, labelled) => {
		// Arrange
		stubCanvas();

		// Act
		renderTreemap(
			[
				{ ...SOLAR, values: [90.5] },
				{ ...COAL, values: [9.5] },
			],
			"#ffffff",
			fontSize,
		);

		// Assert
		expect(Boolean(label("9.5%"))).toBe(labelled);
	},
);

test("axe finds nothing on a labelled treemap", async () => {
	// Arrange
	stubCanvas();

	// Act
	const { container } = renderTreemap([SOLAR, COAL]);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});
