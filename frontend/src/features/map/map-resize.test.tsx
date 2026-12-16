import type {
	GroupProps,
	LayoutChangedMeta,
	PanelProps,
	SeparatorProps,
} from "react-resizable-panels";
import { beforeEach, expect, test, vi } from "vitest";
import { useMapLayout } from "@/features/map/use-map-layout";
import { fireMapEvent, mapDouble } from "@/test/maplibre";
import {
	networkMap,
	openMap,
	serveMap,
	serveNetwork,
} from "@/test/network-map";
import { act, fireEvent, screen, userEvent, waitFor } from "@/test/render";
import { startUserpilot } from "@/test/usage-events";

const panels = vi.hoisted(() => ({
	onLayoutChanged: undefined as GroupProps["onLayoutChanged"],
	defaultSize: undefined as PanelProps["defaultSize"],
	mapMin: undefined as PanelProps["minSize"],
	resize: vi.fn(),
	size: { asPercentage: 0, inPixels: 0 },
	mapPx: 0,
}));

vi.mock("react-resizable-panels", () => ({
	Group: ({ children, onLayoutChanged }: GroupProps) => {
		panels.onLayoutChanged = onLayoutChanged;
		return <div>{children}</div>;
	},
	Panel: ({ children, id, panelRef, defaultSize, minSize }: PanelProps) => {
		if (id === "map-pane") panels.mapMin = minSize;
		if (id === "map-pane" && panelRef && "current" in panelRef)
			panelRef.current = {
				collapse: () => {},
				expand: () => {},
				getSize: () => ({ asPercentage: 0, inPixels: panels.mapPx }),
				isCollapsed: () => false,
				resize: () => {},
			};
		if (id === "table-pane" && panelRef && "current" in panelRef) {
			panels.defaultSize = defaultSize;
			panelRef.current = {
				collapse: () => {},
				expand: () => {},
				getSize: () => panels.size,
				isCollapsed: () => false,
				resize: panels.resize,
			};
		}
		return <div>{children}</div>;
	},
	Separator: ({ "aria-label": label, onDoubleClick }: SeparatorProps) => (
		<hr aria-label={label} onDoubleClick={onDoubleClick} />
	),
}));

const USER: LayoutChangedMeta = { isUserInteraction: true };

beforeEach(() => {
	serveNetwork();
	serveMap(networkMap({ buses: [{ name: "North", x: 10, y: 54 }] }));
	panels.resize.mockClear();
	panels.size = { asPercentage: 260 / 6, inPixels: 260 };
	panels.mapPx = 340;
});

async function openSplit() {
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Split" }));
}

const settle = (share: number) =>
	act(() =>
		panels.onLayoutChanged?.(
			{ "map-pane": 100 - share, "table-pane": share },
			USER,
		),
	);

test("a resize keeps the new height from the layout, not the pane's last measured size", async () => {
	// Arrange
	await openSplit();

	// Act
	settle(40);

	// Assert
	expect(useMapLayout.getState()).toMatchObject({ split: true, height: 240 });
});

test("a keyboard step saves the new height, though the pane has not yet been measured at it", async () => {
	// Arrange
	await openSplit();
	panels.size = { asPercentage: 230 / 6, inPixels: 260 };

	// Act
	settle(230 / 6);

	// Assert
	expect(useMapLayout.getState()).toMatchObject({ split: true, height: 230 });
});

test("releasing below 180 px closes to Map, resets the height and keeps focus on the map", async () => {
	// Arrange
	await openSplit();

	// Act
	settle(20);

	// Assert
	expect(useMapLayout.getState()).toMatchObject({ split: false, height: 260 });
	expect(panels.resize).toHaveBeenCalledWith(260);
	expect(screen.getByRole("region", { name: "Network map" })).toHaveFocus();
});

test("a run of resizes is sent as one panel_resized", async () => {
	// Arrange
	const track = startUserpilot();
	await openSplit();
	track.mockClear();

	// Act
	settle(40);
	settle(45);
	settle(50);

	// Assert
	await waitFor(
		() =>
			expect(resizes(track)).toEqual([
				["panel_resized", { panel: "map_table", reset: "no" }],
			]),
		SETTLED,
	);
});

test("a layout change the user did not make is not saved", async () => {
	// Arrange
	await openSplit();

	// Act
	act(() =>
		panels.onLayoutChanged?.(
			{ "map-pane": 60, "table-pane": 40 },
			{ ...USER, isUserInteraction: false },
		),
	);

	// Assert
	expect(useMapLayout.getState().height).toBe(260);
});

test("a double-click on the handle resets the height", async () => {
	// Arrange
	await openSplit();
	settle(40);

	// Act
	await userEvent.dblClick(
		screen.getByRole("separator", { name: "Resize table" }),
	);

	// Assert
	expect(useMapLayout.getState().height).toBe(260);
	expect(panels.resize).toHaveBeenCalledWith(260);
});

test("the saved height opens the table", async () => {
	// Arrange
	useMapLayout.setState({ height: 400 });

	// Act
	await openSplit();

	// Assert
	expect(panels.defaultSize).toBe(400);
});

test("the map keeps at least 160 px in Split", async () => {
	// Act
	await openSplit();

	// Assert
	expect(panels.mapMin).toBe(160);
});

test("the zoom floor for the new pane lands before the map refits the network", async () => {
	// Arrange
	await openSplit();
	mapDouble.ref.fitBounds.mockClear();
	mapDouble.instance.setMinZoom.mockClear();

	// Act
	act(() => {
		fireMapEvent("onResize", {});
	});

	// Assert
	const floored = mapDouble.instance.setMinZoom.mock.invocationCallOrder[0];
	const fitted = mapDouble.ref.fitBounds.mock.invocationCallOrder[0];
	expect(floored).toBeDefined();
	expect(fitted).toBeDefined();
	expect(floored).toBeLessThan(fitted as number);
});

test("dragging the grip up from Map opens the table at the pointer", async () => {
	// Arrange
	await openMap();
	const grip = screen.getByRole("separator", { name: "Resize table" });

	// Act
	fireEvent.pointerDown(grip, { clientY: 500 });
	fireEvent.pointerMove(window, { clientY: 200 });
	fireEvent.pointerUp(window, { clientY: 200 });

	// Assert
	expect(useMapLayout.getState()).toMatchObject({ split: true, height: 300 });
});

test("a second pointer neither moves nor ends a grip drag", async () => {
	// Arrange
	await openMap();
	const grip = screen.getByRole("separator", { name: "Resize table" });
	fireEvent.pointerDown(grip, { clientY: 500, pointerId: 1 });

	// Act
	fireEvent.pointerMove(window, { clientY: 100, pointerId: 2 });
	fireEvent.pointerUp(window, { clientY: 100, pointerId: 2 });
	fireEvent.pointerMove(window, { clientY: 200, pointerId: 1 });

	// Assert
	expect(useMapLayout.getState()).toMatchObject({ split: true, height: 300 });
});

test("a drag from Map released below 180 px goes back to Map", async () => {
	// Arrange
	await openMap();
	const grip = screen.getByRole("separator", { name: "Resize table" });

	// Act
	fireEvent.pointerDown(grip, { clientY: 500 });
	fireEvent.pointerMove(window, { clientY: 400 });
	fireEvent.pointerUp(window, { clientY: 400 });

	// Assert
	expect(useMapLayout.getState()).toMatchObject({ split: false, height: 260 });
});

// A pointer test above leaves its drag open, which the next click's pointerup ends:
// each test counts from after its page is open.
// Past the settle time, after which a resize is sent.
const SETTLED = { timeout: 3000 };

const resizes = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "panel_resized");

test("a resize the user settles sends panel_resized once, not as a reset", async () => {
	// Arrange
	const track = startUserpilot();
	await openSplit();
	track.mockClear();

	// Act
	settle(40);

	// Assert
	await waitFor(
		() =>
			expect(resizes(track)).toEqual([
				["panel_resized", { panel: "map_table", reset: "no" }],
			]),
		SETTLED,
	);
});

test("a layout change the user did not make sends no panel_resized", async () => {
	// Arrange
	const track = startUserpilot();
	await openSplit();
	track.mockClear();

	// Act
	act(() =>
		panels.onLayoutChanged?.(
			{ "map-pane": 60, "table-pane": 40 },
			{ ...USER, isUserInteraction: false },
		),
	);

	// Assert
	expect(resizes(track)).toEqual([]);
});

test("a double-click on the handle sends panel_resized as a reset", async () => {
	// Arrange
	const track = startUserpilot();
	await openSplit();
	track.mockClear();

	// Act
	await userEvent.dblClick(
		screen.getByRole("separator", { name: "Resize table" }),
	);

	// Assert
	await waitFor(
		() =>
			expect(resizes(track)).toEqual([
				["panel_resized", { panel: "map_table", reset: "yes" }],
			]),
		SETTLED,
	);
});

test("a double-click on the grip in Map sends panel_resized as a reset", async () => {
	// Arrange
	const track = startUserpilot();
	await openMap();
	track.mockClear();

	// Act
	await userEvent.dblClick(
		screen.getByRole("separator", { name: "Resize table" }),
	);

	// Assert
	await waitFor(
		() =>
			expect(resizes(track)).toEqual([
				["panel_resized", { panel: "map_table", reset: "yes" }],
			]),
		SETTLED,
	);
});

test("a grip drag from Map sends panel_resized once, as it ends", async () => {
	// Arrange
	const track = startUserpilot();
	await openMap();
	track.mockClear();
	const grip = screen.getByRole("separator", { name: "Resize table" });
	fireEvent.pointerDown(grip, { clientY: 500 });
	fireEvent.pointerMove(window, { clientY: 300 });
	fireEvent.pointerMove(window, { clientY: 200 });
	expect(resizes(track)).toEqual([]);

	// Act
	fireEvent.pointerUp(window, { clientY: 200 });

	// Assert
	await waitFor(
		() =>
			expect(resizes(track)).toEqual([
				["panel_resized", { panel: "map_table", reset: "no" }],
			]),
		SETTLED,
	);
});
