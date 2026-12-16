import type { ComponentColumns } from "@tz-ps-conductor/sdk/generated/model";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	MAP_COLUMNS_META_KEY,
	type McpMapSummary,
	McpMapView,
} from "@/features/mcp-map/mcp-map-view";
import { features, fireMapEvent, mapDouble } from "@/test/maplibre";
import { act, renderWithQuery as render, screen } from "@/test/render";

interface Answer {
	structuredContent?: unknown;
	_meta?: Record<string, unknown>;
}

interface Host {
	theme: string | undefined;
	refuses: boolean;
	answer: (answer: Answer) => void;
	changeContext: (changed: { theme?: string }) => void;
}

const host = vi.hoisted(
	(): Host => ({
		theme: "light",
		refuses: false,
		answer: () => {},
		changeContext: () => {},
	}),
);

vi.mock("@modelcontextprotocol/ext-apps", () => ({
	App: class {
		ontoolresult?: (result: Answer) => void;
		onhostcontextchanged?: (changed: { theme?: string }) => void;

		connect() {
			host.answer = (answer) => this.ontoolresult?.(answer);
			host.changeContext = (changed) => {
				host.theme = changed.theme ?? host.theme;
				this.onhostcontextchanged?.(changed);
			};
			return host.refuses
				? Promise.reject(new Error("no host answered"))
				: Promise.resolve();
		}

		getHostContext() {
			return { theme: host.theme };
		}

		close() {
			return Promise.resolve();
		}
	},
}));

const SUMMARY: McpMapSummary = {
	project: "gb",
	name: "grid",
	version_id: "v2",
};

function columnsOf(buses: {
	name: string[];
	x: (number | null)[];
	y: (number | null)[];
}): ComponentColumns {
	return {
		version_id: "v2",
		types: {
			buses: {
				name: buses.name,
				columns: {
					x: buses.x,
					y: buses.y,
					v_nom: buses.name.map(() => 400),
					carrier: buses.name.map(() => "AC"),
				},
				total: buses.name.length,
			},
			lines: {
				name: ["London to Leeds"],
				columns: {
					bus0: ["London"],
					bus1: ["Leeds"],
					s_nom: [2000],
					length: [270],
				},
				total: 1,
			},
		},
		limit: null,
		offset: 0,
	};
}

const PLACED = columnsOf({
	name: ["Leeds", "London"],
	x: [-1.55, -0.13],
	y: [53.8, 51.51],
});

const answerOf = (columns: ComponentColumns): Answer => ({
	structuredContent: SUMMARY,
	_meta: { [MAP_COLUMNS_META_KEY]: columns },
});

async function renderView(theme: string | null = "light") {
	host.theme = theme ?? undefined;
	render(<McpMapView />);
	await act(async () => {});
}

beforeEach(() => {
	host.refuses = false;
});

afterEach(() => {
	vi.restoreAllMocks();
	document.documentElement.classList.remove("dark", "light");
});

test("says it waits until the tool's answer arrives", async () => {
	await renderView();

	expect(screen.getByText("Waiting for the map's data")).toBeVisible();
});

test("draws the buses and the lines of the answer's columns, and names the project and the network", async () => {
	await renderView();

	act(() => host.answer(answerOf(PLACED)));

	expect(screen.getByRole("heading", { name: "Map" })).toBeVisible();
	expect(screen.getByText("gb / grid")).toBeVisible();
	expect(screen.getByTestId("map")).toBeVisible();
	expect(features("buses").map((bus) => bus.properties.name)).toEqual([
		"Leeds",
		"London",
	]);
	expect(screen.queryByText(/not shown/)).not.toBeInTheDocument();
});

test("counts the buses it cannot place, under the map", async () => {
	await renderView();

	act(() =>
		host.answer(
			answerOf(
				columnsOf({
					name: ["Leeds", "London", "Nowhere", "Off the globe"],
					x: [-1.55, -0.13, 0, 500],
					y: [53.8, 51.51, 0, 10],
				}),
			),
		),
	);

	expect(screen.getByText("2 buses not shown")).toBeVisible();
	expect(features("buses")).toHaveLength(2);
});

test("says so in place of the map when no bus holds coordinates", async () => {
	await renderView();

	act(() =>
		host.answer(answerOf(columnsOf({ name: ["Nowhere"], x: [0], y: [0] }))),
	);

	expect(
		screen.getByText("This network's buses have no coordinates"),
	).toBeVisible();
	expect(screen.queryByTestId("map")).not.toBeInTheDocument();
});

test("says so in place of the map when the coordinates are not longitude and latitude", async () => {
	await renderView();

	act(() =>
		host.answer(
			answerOf(columnsOf({ name: ["Far"], x: [432000], y: [5630000] })),
		),
	);

	expect(
		screen.getByText(
			"This network's coordinates are not longitude and latitude",
		),
	).toBeVisible();
});

test("says so in place of the map when the device cannot draw it", async () => {
	await renderView();
	act(() => host.answer(answerOf(PLACED)));

	act(() =>
		fireMapEvent("onError", { error: { name: "GPUInitializationError" } }),
	);

	expect(screen.getByText("This device can't draw the map")).toBeVisible();
	expect(screen.queryByTestId("map")).not.toBeInTheDocument();
});

test("draws on the plain basemap when the basemap fails before it loads", async () => {
	await renderView();
	act(() => host.answer(answerOf(PLACED)));
	const style = mapDouble.props?.mapStyle;

	act(() => fireMapEvent("onError", { error: { name: "AJAXError" } }));

	expect(screen.getByTestId("map")).toBeVisible();
	expect(mapDouble.props?.mapStyle).not.toEqual(style);
});

test("says so when the answer holds no columns", async () => {
	await renderView();

	act(() => host.answer({ structuredContent: SUMMARY }));

	expect(screen.getByText("The tool answered no map data.")).toBeVisible();
});

test("draws a later answer that holds columns, after one that held none", async () => {
	await renderView();
	act(() => host.answer({ structuredContent: SUMMARY }));

	act(() => host.answer(answerOf(PLACED)));

	expect(
		screen.queryByText("The tool answered no map data."),
	).not.toBeInTheDocument();
	expect(screen.getByTestId("map")).toBeVisible();
});

test("shows the reason when no host answers", async () => {
	host.refuses = true;

	await renderView();

	expect(screen.getByText("Error: no host answered")).toBeVisible();
});

test("takes the host's theme, and follows a change of it", async () => {
	await renderView("dark");

	expect(document.documentElement).toHaveClass("dark");

	act(() => host.changeContext({ theme: "light" }));

	expect(document.documentElement).toHaveClass("light");
	expect(document.documentElement).not.toHaveClass("dark");
});

test("follows the system's theme while the host sends none", async () => {
	vi.spyOn(window, "matchMedia").mockImplementation(
		(query) =>
			({
				media: query,
				matches: true,
				addEventListener: () => {},
				removeEventListener: () => {},
			}) as unknown as MediaQueryList,
	);

	await renderView(null);

	expect(document.documentElement).toHaveClass("dark");
});
