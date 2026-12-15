import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import type {
	GroupProps,
	LayoutChangedMeta,
	PanelProps,
	SeparatorProps,
} from "react-resizable-panels";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useSidePanelWidths } from "@/hooks/use-side-panel-width";
import { arrange, field, NETWORK } from "@/test/components";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "@/test/render";
import { startUserpilot } from "@/test/usage-events";

const panels = vi.hoisted(() => ({
	onLayoutChanged: undefined as GroupProps["onLayoutChanged"],
	defaultSize: undefined as PanelProps["defaultSize"],
	minSizes: {} as Record<string, PanelProps["minSize"]>,
	resize: vi.fn(),
	px: { grid: 0, side: 0 },
}));

vi.mock("react-resizable-panels", () => ({
	Group: ({ children, onLayoutChanged }: GroupProps) => {
		panels.onLayoutChanged = onLayoutChanged;
		return <div>{children}</div>;
	},
	Panel: ({ children, id, panelRef, defaultSize, minSize }: PanelProps) => {
		const side = id !== "grid-pane";
		panels.minSizes[side ? "side" : "grid"] = minSize;
		if (side) panels.defaultSize = defaultSize;
		if (panelRef && "current" in panelRef)
			panelRef.current = {
				collapse: () => {},
				expand: () => {},
				getSize: () => ({
					asPercentage: 0,
					inPixels: side ? panels.px.side : panels.px.grid,
				}),
				isCollapsed: () => false,
				resize: side ? panels.resize : () => {},
			};
		return <div>{children}</div>;
	},
	Separator: ({ "aria-label": label, onDoubleClick }: SeparatorProps) => (
		<hr aria-label={label} onDoubleClick={onDoubleClick} />
	),
}));

const USER: LayoutChangedMeta = { isUserInteraction: true };

beforeEach(() => {
	// A window wide enough to lay the panel beside the grid.
	const real = window.matchMedia;
	vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
		...real(query),
		matches: query === "(min-width: 48rem)",
	}));
	onTestFinished(() => {
		vi.mocked(window.matchMedia).mockRestore();
		useSidePanelWidths.setState({ component: undefined });
	});
	panels.resize.mockClear();
	panels.px = { grid: 640, side: 360 };
	arrange({
		fields: { generators: [field("p_nom", { rank: 1 })] },
		rows: {
			generators: [
				{ component_type: "Generator", name: "G1" } as ComponentBody,
			],
		},
	});
});

async function openPanel() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators?add=true`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
	await screen.findByRole("form", { name: "Add generators" });
}

const settle = (share: number, meta = USER) =>
	act(() =>
		panels.onLayoutChanged?.(
			{ "grid-pane": 100 - share, "side-component": share },
			meta,
		),
	);

test("a resize the user makes keeps the panel's new width", async () => {
	// Arrange
	await openPanel();

	// Act
	settle(45);

	// Assert
	expect(useSidePanelWidths.getState().component).toBe(450);
});

test("a layout change the user did not make keeps no width", async () => {
	// Arrange
	await openPanel();

	// Act
	settle(45, { ...USER, isUserInteraction: false });

	// Assert
	expect(useSidePanelWidths.getState().component).toBeUndefined();
});

test("a double-click on the handle resets the panel's width", async () => {
	// Arrange
	await openPanel();
	settle(45);

	// Act
	await userEvent.dblClick(
		screen.getByRole("separator", { name: "Resize panel" }),
	);

	// Assert
	expect(useSidePanelWidths.getState().component).toBeUndefined();
	expect(panels.resize).toHaveBeenCalledWith(360);
});

test("the kept width opens the panel, which keeps 320 px and leaves the grid 384 px", async () => {
	// Arrange
	useSidePanelWidths.setState({ component: 500 });

	// Act
	await openPanel();

	// Assert
	expect(panels.defaultSize).toBe(500);
	expect(panels.minSizes).toEqual({ grid: 384, side: 320 });
});

// Past the settle time, after which a resize is sent.
const SETTLED = { timeout: 3000 };

test("a drag the user ends sends panel_resized for the side panel once", async () => {
	// Arrange
	const track = startUserpilot();
	await openPanel();

	// Act
	settle(45);
	settle(30, { ...USER, isUserInteraction: false });

	// Assert
	await waitFor(
		() =>
			expect(track.mock.calls).toEqual([
				["panel_resized", { panel: "side_panel", reset: "no" }],
			]),
		SETTLED,
	);
});

test("a double-click on the handle sends panel_resized as a reset", async () => {
	// Arrange
	const track = startUserpilot();
	await openPanel();

	// Act
	await userEvent.dblClick(
		screen.getByRole("separator", { name: "Resize panel" }),
	);

	// Assert
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("panel_resized", {
				panel: "side_panel",
				reset: "yes",
			}),
		SETTLED,
	);
});
