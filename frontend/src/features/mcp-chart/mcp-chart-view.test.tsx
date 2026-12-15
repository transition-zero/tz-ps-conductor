import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	type McpChartData,
	McpChartView,
} from "@/features/mcp-chart/mcp-chart-view";
import { act, renderWithQuery as render, screen } from "@/test/render";

interface Host {
	theme: string | undefined;
	refuses: boolean;
	answer: (structuredContent: unknown) => void;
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
		ontoolresult?: (result: { structuredContent?: unknown }) => void;
		onhostcontextchanged?: (changed: { theme?: string }) => void;

		connect() {
			host.answer = (structuredContent) =>
				this.ontoolresult?.({ structuredContent });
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

const STARTS = [0, 24, 48];
const SUPPLY: McpChartData = {
	project: "demo",
	name: "three-node",
	chart_type: "stacked-area",
	group_by: ["time", "carrier"],
	values: {
		version_id: "v1",
		results_run_id: "run-1",
		expression: "supply(Generator)",
		unit: "MWh",
		varies_over_time: true,
		component_types: ["Generator"],
		aggregate: "sum",
		time: { offset: 0, limit: 72, reduced_by: "mean", starts: STARTS },
		keys: [
			{ by: "carrier", values: ["solar", "gas"], total: 2, has_other: false },
		],
		series: [
			{ groups: [0], values: [310, 420, 380], negative: null },
			{ groups: [1], values: [240, 350, 90], negative: null },
		],
		ignored_page_keys: [],
		columns: [],
	},
	bucket_labels: [
		"2030-01-01T00:00:00",
		"2030-01-02T00:00:00",
		"2030-01-03T00:00:00",
	],
	looks: [{ key: "carrier", name: "solar", color: "#f9d002", label: "Solar" }],
	notes: [],
};
const CAPACITY: McpChartData = {
	...SUPPLY,
	chart_type: "column",
	group_by: ["carrier"],
	values: {
		...SUPPLY.values,
		results_run_id: null,
		expression: "Generator.p_nom",
		unit: "MW",
		varies_over_time: false,
		time: null,
		series: [{ groups: [], values: [50, 200], negative: null }],
	},
	bucket_labels: null,
};

async function renderView(theme: string | null = "light") {
	host.theme = theme ?? undefined;
	render(<McpChartView />);
	await act(async () => {});
}

/** Puts a system theme the test can change in place of jsdom's, and answers the change. */
function stubSystemTheme() {
	const system = { dark: false };
	const listeners = new Set<() => void>();
	vi.spyOn(window, "matchMedia").mockImplementation(
		(query) =>
			({
				media: query,
				get matches() {
					return system.dark;
				},
				addEventListener: (_type: string, listener: () => void) =>
					listeners.add(listener),
				removeEventListener: (_type: string, listener: () => void) =>
					listeners.delete(listener),
			}) as unknown as MediaQueryList,
	);
	return (dark: boolean) => {
		system.dark = dark;
		for (const listener of listeners) listener();
	};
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

	expect(screen.getByText("Waiting for the chart's data")).toBeVisible();
});

test("titles a measure with its label, and names the project and the network", async () => {
	await renderView();

	act(() => host.answer(SUPPLY));

	expect(
		screen.getByRole("heading", {
			name: "Supply over time, coloured by carrier",
		}),
	).toBeVisible();
	expect(screen.getByText("demo / three-node")).toBeVisible();
});

test("labels the groups of any key the answer gives looks for", async () => {
	await renderView();

	act(() =>
		host.answer({
			...SUPPLY,
			group_by: ["time", "zone"],
			values: {
				...SUPPLY.values,
				keys: [{ by: "zone", values: ["n", "s"], total: 2, has_other: false }],
			},
			looks: [{ key: "zone", name: "n", color: null, label: "North" }],
		}),
	);

	expect(screen.getByText("North")).toBeVisible();
	expect(screen.getByText("s")).toBeVisible();
});

test("draws a chart an older server answered, which holds no looks", async () => {
	await renderView();

	act(() => host.answer({ ...SUPPLY, looks: undefined }));

	expect(screen.getByText("solar")).toBeVisible();
});

test("titles one plain attribute with the attribute's name", async () => {
	await renderView();

	act(() => host.answer(CAPACITY));

	expect(
		screen.getByRole("heading", { name: "p_nom by carrier" }),
	).toBeVisible();
});

test("says how a bucketed period is reduced and split, and does not call it as modelled", async () => {
	await renderView();

	act(() => host.answer(SUPPLY));

	expect(
		screen.getByText(
			"Each point is the mean of one of 3 buckets, over 72 time steps",
		),
	).toBeVisible();
	expect(
		screen.getByText(
			"The buckets split the time steps by count, not by the time each one covers",
		),
	).toBeVisible();
	expect(screen.queryByText(/as modelled/)).not.toBeInTheDocument();
});

test("calls a period with one point for each time step as modelled", async () => {
	await renderView();

	act(() =>
		host.answer({
			...SUPPLY,
			values: {
				...SUPPLY.values,
				time: { offset: 0, limit: 3, reduced_by: "mean", starts: [0, 1, 2] },
			},
		}),
	);

	expect(screen.getByText(/as modelled/)).toBeVisible();
	expect(screen.queryByText(/buckets/)).not.toBeInTheDocument();
});

test("shows each note of the answer as the server wrote it", async () => {
	await renderView();

	act(() =>
		host.answer({ ...CAPACITY, notes: ["no component holds 'carrier'"] }),
	);

	expect(screen.getByText("no component holds 'carrier'")).toBeVisible();
});

test("says so when the answer holds no chart data", async () => {
	await renderView();

	act(() => host.answer({ status: "succeeded" }));

	expect(screen.getByText("The tool answered no chart data.")).toBeVisible();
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
	const changeSystemTheme = stubSystemTheme();
	await renderView(null);

	expect(document.documentElement).toHaveClass("light");

	act(() => changeSystemTheme(true));

	expect(document.documentElement).toHaveClass("dark");
	expect(document.documentElement).not.toHaveClass("light");
});

test("keeps the host's theme when the system's theme changes", async () => {
	const changeSystemTheme = stubSystemTheme();
	await renderView("light");

	act(() => changeSystemTheme(true));

	expect(document.documentElement).toHaveClass("light");
});

test("keeps the host's theme when the host changes another field", async () => {
	await renderView("dark");

	act(() => host.changeContext({}));

	expect(document.documentElement).toHaveClass("dark");
	expect(document.documentElement).not.toHaveClass("light");
});
