import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { RunMethod } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkMethodsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunLogMockHandler,
	getGetRunMockHandler,
	getGetRunResponseMock,
	getListNetworkMethodsMockHandler,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import type {
	GroupProps,
	LayoutChangedMeta,
	PanelProps,
	SeparatorProps,
} from "react-resizable-panels";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SETTLE_MS } from "@/features/product-tips/track-settled";
import { useLogsSheetHeight } from "@/features/solve/use-logs-sheet-height";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

// jsdom lays nothing out, so the library is replaced by one that reports the props the
// sheet passes and lets a test play the layouts it would announce.
const panels = vi.hoisted(() => ({
	onLayoutChanged: undefined as GroupProps["onLayoutChanged"],
	defaultSize: undefined as PanelProps["defaultSize"],
	behaviour: undefined as PanelProps["groupResizeBehavior"],
	minSize: {} as Record<string, PanelProps["minSize"]>,
	resize: vi.fn(),
	gapPx: 0,
	sheetPx: 0,
}));

vi.mock("react-resizable-panels", () => {
	const handle = (
		px: () => number,
		resize: (size: number | string) => void,
	) => ({
		collapse: () => {},
		expand: () => {},
		getSize: () => ({ asPercentage: 0, inPixels: px() }),
		isCollapsed: () => false,
		resize,
	});
	return {
		Group: ({ children, onLayoutChanged }: GroupProps) => {
			panels.onLayoutChanged = onLayoutChanged;
			return <div>{children}</div>;
		},
		Panel: ({
			children,
			id,
			panelRef,
			defaultSize,
			groupResizeBehavior,
			minSize,
		}: PanelProps) => {
			if (id !== undefined) panels.minSize[id] = minSize;
			if (panelRef && "current" in panelRef) {
				if (id === "logs-gap")
					panelRef.current = handle(
						() => panels.gapPx,
						() => {},
					);
				if (id === "logs-sheet") {
					panels.defaultSize = defaultSize;
					panels.behaviour = groupResizeBehavior;
					panelRef.current = handle(() => panels.sheetPx, panels.resize);
				}
			}
			return <div>{children}</div>;
		},
		Separator: ({ "aria-label": label, onDoubleClick }: SeparatorProps) => (
			<hr aria-label={label} onDoubleClick={onDoubleClick} />
		),
	};
});

const NETWORK = "/projects/gb/networks/zonal";
const USER: LayoutChangedMeta = { isUserInteraction: true };

const OPTIMISE = {
	name: "optimize",
	label: "Optimise",
	description: "Optimise the network.",
	preconditions: [],
	writes: "results",
	has_objective: true,
	is_offered: true,
	options: [],
} as RunMethod;

const RUN = getGetRunResponseMock({
	id: "r1",
	status: "succeeded",
	method: "optimize",
	solve_params: {},
	started_at: "2026-11-25T10:00:00Z",
	objective: null,
	failure_reason: null,
	output_version_id: null,
	warnings: [],
	network: { project: "gb", name: "zonal", version_id: "id5" },
});

beforeEach(() => {
	overviewReads();
	panels.resize.mockClear();
	panels.gapPx = 400;
	panels.sheetPx = 400;
	useLogsSheetHeight.setState({ height: null });
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "PyPSA",
				version_id: "id6",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: Number(String(params.versionId).slice(2)),
			}),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetCapabilitiesMockHandler(),
		getListFrameworkMethodsMockHandler({ items: [OPTIMISE] }),
		getListNetworkMethodsMockHandler({
			version_id: "id6",
			items: [
				{
					name: "optimize",
					is_available: true,
					reason: null,
					detail: "",
					warnings: [],
				},
			],
		}),
		getListRunsMockHandler(() => ({
			items: [RUN],
			total: 1,
			limit: 10,
			offset: 0,
		})),
		getGetRunMockHandler(() => RUN),
		getGetRunLogMockHandler(() => ({
			lines: [],
			next_after: 0,
			complete: true,
			attempt: { job_id: "j1", attempt: 1, restart: 0 },
		})),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

async function openSheet() {
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Succeeded" }),
	);
	await screen.findByRole("region", { name: "Solver logs" });
}

test("a resize saves the height from the new layout, not the sheet's last measured size", async () => {
	// Arrange
	await openSheet();

	// Act
	act(() =>
		panels.onLayoutChanged?.({ "logs-gap": 40, "logs-sheet": 60 }, USER),
	);

	// Assert
	expect(useLogsSheetHeight.getState().height).toBe(480);
});

test("a layout change the user did not make is not saved", async () => {
	// Arrange
	await openSheet();

	// Act
	act(() =>
		panels.onLayoutChanged?.(
			{ "logs-gap": 40, "logs-sheet": 60 },
			{ ...USER, isUserInteraction: false },
		),
	);

	// Assert
	expect(useLogsSheetHeight.getState().height).toBeNull();
});

test("the sheet keeps 80 px above it and is never shorter than 200 px", async () => {
	// Act
	await openSheet();

	// Assert
	expect(panels.minSize).toEqual({ "logs-gap": 80, "logs-sheet": 200 });
});

test("a saved height opens the sheet at that height and keeps it as the window resizes", async () => {
	// Arrange
	useLogsSheetHeight.setState({ height: 320 });

	// Act
	await openSheet();

	// Assert
	expect(panels.defaultSize).toBe(320);
	expect(panels.behaviour).toBe("preserve-pixel-size");
});

test("with no saved height the sheet opens at half the window and keeps that share", async () => {
	// Act
	await openSheet();

	// Assert
	expect(panels.defaultSize).toBe("50%");
	expect(panels.behaviour).toBe("preserve-relative-size");
});

test("a double-click on the handle returns the sheet to half the window and forgets the height", async () => {
	// Arrange
	useLogsSheetHeight.setState({ height: 320 });
	await openSheet();

	// Act
	await userEvent.dblClick(
		screen.getByRole("separator", { name: "Resize the solver log" }),
	);

	// Assert
	expect(panels.resize).toHaveBeenCalledWith("50%");
	expect(useLogsSheetHeight.getState().height).toBeNull();
});

test.each([
	["the saved height", 600, 600],
	["half the window", null, "50%"],
])(
	"a window resize asks again for %s, which a short window had clamped",
	async (_, saved, asked) => {
		// Arrange
		useLogsSheetHeight.setState({ height: saved });
		await openSheet();
		panels.resize.mockClear();

		// Act
		act(() => {
			window.dispatchEvent(new Event("resize"));
		});

		// Assert
		expect(panels.resize).toHaveBeenCalledWith(asked);
	},
);

test("a run of resizes sends panel_resized once it pauses", async () => {
	// Arrange
	const track = startUserpilot();
	await openSheet();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	act(() => {
		panels.onLayoutChanged?.({ "logs-gap": 40, "logs-sheet": 60 }, USER);
		panels.onLayoutChanged?.({ "logs-gap": 45, "logs-sheet": 55 }, USER);
		panels.onLayoutChanged?.(
			{ "logs-gap": 50, "logs-sheet": 50 },
			{ ...USER, isUserInteraction: false },
		);
		vi.advanceTimersByTime(SETTLE_MS);
	});

	// Assert
	expect(
		track.mock.calls.filter(([event]) => event === "panel_resized"),
	).toEqual([["panel_resized", { panel: "solve_log", reset: "no" }]]);
});

test("a double-click on the handle sends panel_resized as a reset", async () => {
	// Arrange
	const track = startUserpilot();
	await openSheet();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	act(() => {
		fireEvent.doubleClick(
			screen.getByRole("separator", { name: "Resize the solver log" }),
		);
		vi.advanceTimersByTime(SETTLE_MS);
	});

	// Assert
	expect(
		track.mock.calls.filter(([event]) => event === "panel_resized"),
	).toEqual([["panel_resized", { panel: "solve_log", reset: "yes" }]]);
});
