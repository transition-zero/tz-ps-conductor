import {
	getEditComponentsWithFormDataMockHandler,
	getEditComponentsWithJsonMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
	getUpdateNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { setWindow, stubPlotRect } from "@/components/chart/testing";
import { gridTestId, watchScroll } from "@/components/data-grid/testing";
import { axisFingerprint, removeSeries } from "@/features/drafts/series-draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
	updateSeries,
} from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { seriesQueryOptions } from "@/features/series/series-read";
import { captureResizeObservers } from "@/test/clipping";
import { arrange, COUNTS, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { cellOf, checkboxOf, findCellOf, queryCellOf } from "@/test/grid-rows";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { wholeText } from "@/test/text";
import { startUserpilot } from "@/test/usage-events";
import { anotherTab, holdElsewhere } from "@/test/web-locks";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
	field("p", { group: "operation", unit: "MW", rank: 2, pairedInput: null }),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", p_nom: 900 }),
];

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: {},
	series: { "Z2 wind": { p: 3 } },
};

function answer(
	values: NetworkSeries["series"][string][string][string],
	attribute = "p_max_pu",
	timesteps: readonly string[] = LABELS,
): NetworkSeries {
	return {
		version_id: "v7",
		timesteps: [...timesteps],
		series: { generators: { [attribute]: { "Z2 wind": values } } },
	};
}

// Each read the panel sends, by path and query.
function countReads(
	handler = getGetNetworkSeriesMockHandler,
	values: NetworkSeries["series"][string][string][string] = [0.2, "NaN", 0.8],
	timesteps: readonly string[] = LABELS,
) {
	const reads: URL[] = [];
	server.use(
		handler(({ request }) => {
			const url = new URL(request.url);
			reads.push(url);
			return answer(values, url.searchParams.get("attribute") ?? "", timesteps);
		}),
	);
	return reads;
}

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: LABELS,
	});
});

const downloads = captureDownloads();

async function open(location = `${NETWORK}/components/generators`) {
	const shown = await renderWithRouter({ initialLocation: location });
	await findCellOf("Z1 gas", "name");
	return shown;
}

const chip = (row: string, column = "p_max_pu") =>
	within(cellOf(row, column)).getByRole("button", {
		name: /^Series · [\d,]+ steps?$/,
	});

const panel = () => screen.findByRole("region", { name: "Z2 wind" });

const statistic = (within_: HTMLElement, term: string) =>
	within(within_).getByText(term, { selector: "dt" }).nextElementSibling
		?.textContent;

test("a chip opens its series in a side panel with the statistics and every value", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	expect(
		within(shown).getByText(wholeText("p_max_pu · p.u. · 3 hourly steps")),
	).toBeVisible();
	const values = await within(shown).findByRole("grid", {
		name: "Values of p_max_pu",
	});
	expect(statistic(shown, "Min")).toBe("0.2");
	expect(statistic(shown, "Max")).toBe("0.8");
	expect(statistic(shown, "Mean")).toBe("0.5");
	expect(statistic(shown, "NaN / ±∞")).toBe("1 / 0");
	expect(
		within(values).getByTestId(gridTestId.cell("2", "value")),
	).toHaveTextContent("0.8");
	expect(
		within(values).getByTestId(gridTestId.cell("1", "timestep")),
	).toHaveTextContent("2019-01-07 01:00");
	expect(
		within(shown).getByRole("img", { name: /p_max_pu of Z2 wind/ }),
	).toBeInTheDocument();
	expect((await axe.run(shown)).violations).toEqual([]);
});

test("a series cell sets its chip at the start, as the boards draw it, where a number sits at the end", async () => {
	// Arrange
	storeDraft({
		values: {
			generators: { p_max_pu: { "Z1 gas": new Float64Array([1, 1, 1]) } },
		},
	});

	// Act
	await open();

	// Assert
	const starts = (row: string) => {
		const held = cellOf(row, "p_max_pu").querySelector(
			'[data-slot="series-cell"]',
		);
		return (
			held !== null &&
			held.classList.contains("w-full") &&
			held.closest(".justify-end") === null
		);
	};
	expect(starts("Z2 wind")).toBe(true);
	expect(starts("Z1 gas")).toBe(true);
});

test("the chip whose series is open in the panel is highlighted until the panel closes", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();

	// Act
	await user.click(chip("Z2 wind"));
	await panel();

	// Assert
	expect(chip("Z2 wind")).toHaveAttribute("aria-expanded", "true");
	expect(chip("Z2 wind")).toHaveClass("bg-accent", "text-foreground");
	await user.click(screen.getByRole("button", { name: "Close" }));
	expect(chip("Z2 wind")).toHaveAttribute("aria-expanded", "false");
	expect(chip("Z2 wind")).not.toHaveClass("bg-accent");
});

test("the panel reads its series once, under the key the hover card shares", async () => {
	// Arrange
	const user = userEvent.setup();
	const reads = countReads();
	const { queryClient } = await open();
	await user.click(chip("Z2 wind"));
	await within(await panel()).findByRole("grid");

	// Act
	await user.click(screen.getByRole("button", { name: "Close" }));
	await user.click(chip("Z2 wind"));
	await within(await panel()).findByRole("grid");

	// Assert
	expect(reads).toHaveLength(1);
	const [read] = reads;
	expect(read?.searchParams.getAll("component")).toEqual(["Z2 wind"]);
	expect(read?.searchParams.get("version")).toBe("v7");
	expect(
		queryClient.getQueryData(
			seriesQueryOptions({
				project: "gb",
				network: "zonal",
				type: "generators",
				attribute: "p_max_pu",
				component: "Z2 wind",
				version: "v7",
				steps: 3,
			}).queryKey,
		),
	).toEqual({ version_id: "v7", timesteps: LABELS, values: [0.2, "NaN", 0.8] });
});

test("a series the cache already holds, as the hover card leaves it, opens with no read", async () => {
	// Arrange
	const user = userEvent.setup();
	const reads = countReads();
	const { queryClient } = await open();
	queryClient.setQueryData(
		seriesQueryOptions({
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			component: "Z2 wind",
			version: "v7",
			steps: 3,
		}).queryKey,
		{ version_id: "v7", timesteps: LABELS, values: [0.1, 0.3, 0.5] },
	);

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	expect(statistic(shown, "Mean")).toBe("0.3");
	expect(reads).toHaveLength(0);
});

test("an earlier version's series takes no edit and says why", async () => {
	// Arrange
	const user = userEvent.setup();
	const reads = countReads();
	await open(`${NETWORK}/versions/v5/components/generators`);

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	expect(within(shown).getByText("Read-only")).toBeVisible();
	expect(
		within(shown).getByText(
			wholeText("p_max_pu · p.u. · Version 3 · 3 hourly steps"),
		),
	).toBeVisible();
	expect(
		within(shown).getByText("An earlier version is read-only."),
	).toBeVisible();
	await within(shown).findByRole("grid");
	expect(reads[0]?.searchParams.get("version")).toBe("v5");
	expect(within(shown).queryByRole("textbox")).toBeNull();
});

test("an output's series is read from the results, takes no edit and says why", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	const inputs = countReads();
	const outputs = countReads(
		getGetNetworkOutputSeriesMockHandler,
		[100, 200, 300],
	);
	await open();

	// Act
	await user.click(chip("Z2 wind", "p"));

	// Assert
	const shown = await panel();
	expect(within(shown).getByText("Read-only")).toBeVisible();
	expect(
		within(shown).getByText(
			wholeText("p · MW · Output of run run12345, version 3 · 3 hourly steps"),
		),
	).toBeVisible();
	expect(within(shown).getByText("An output is read-only.")).toBeVisible();
	await within(shown).findByRole("grid", { name: "Values of p" });
	expect(statistic(shown, "Max")).toBe("300");
	expect(outputs).toHaveLength(1);
	expect(inputs).toHaveLength(0);
});

test("a statistic is shown short, with float noise as 0, and in full on hover", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	countReads(
		getGetNetworkOutputSeriesMockHandler,
		[-1.56e-13, 3672190.85489, 2.3163725],
	);
	await open();

	// Act
	await user.click(chip("Z2 wind", "p"));

	// Assert
	const shown = await panel();
	await within(shown).findByRole("grid", { name: "Values of p" });
	expect(statistic(shown, "Min")).toBe("0");
	expect(statistic(shown, "Max")).toBe("3,672,191");
	expect(statistic(shown, "Mean")).toBe("1,224,064");
	expect(
		within(shown).getByText("3,672,191", { selector: "dd" }),
	).toHaveAttribute("title", "3,672,190.85489");
});

test("a statistic's hover shows every digit, even when the tile shows them all", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler, [0.00012345, 0.5, 1]);
	await open();

	// Act
	await user.click(chip("Z2 wind", "p"));

	// Assert
	const shown = await panel();
	await within(shown).findByRole("grid", { name: "Values of p" });
	expect(
		within(shown).getByText("0.0001235", { selector: "dd" }),
	).toHaveAttribute("title", "0.00012345");
	expect(within(shown).getByText("1", { selector: "dd" })).toHaveAttribute(
		"title",
		"1",
	);
});

test("a failed read shows the server's detail, and Try again reads it again", async () => {
	// Arrange
	const user = userEvent.setup();
	let failing = true;
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			if (failing)
				throw HttpResponse.json(
					{
						type: "/problems/timeout",
						title: "Timeout",
						status: 504,
						detail: "The server did not answer in time.",
					},
					{
						status: 504,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return answer([0.2, 0.4, 0.6]);
		}),
	);
	await open();

	// Act
	await user.click(chip("Z2 wind"));
	const alert = await within(await panel()).findByRole("alert");
	failing = false;
	await user.click(within(alert).getByRole("button", { name: "Try again" }));

	// Assert
	expect(alert).toHaveTextContent("Could not read the series.");
	expect(alert).toHaveTextContent("The server did not answer in time.");
	const shown = await panel();
	await within(shown).findByRole("grid");
	expect(statistic(shown, "Mean")).toBe("0.4");
	expect(within(shown).queryByRole("alert")).toBeNull();
});

test("Download saves this series as a CSV", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	await user.click(within(shown).getByRole("button", { name: "Download CSV" }));

	// Assert
	expect(downloads.map((each) => each.fileName)).toEqual([
		"Z2 wind-p_max_pu.csv",
	]);
	expect(await downloads[0]?.text).toBe(
		[
			'"timestep","p_max_pu [p.u.]"',
			'"2019-01-07 00:00","0.2"',
			'"2019-01-07 01:00","NaN"',
			'"2019-01-07 02:00","0.8"',
		].join("\r\n"),
	);
});

test("Download CSV in Load's menu saves the same CSV", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	await user.click(
		within(shown).getByRole("button", { name: "More ways to load or save" }),
	);
	expect(
		await screen.findByRole("menuitem", { name: "Download CSV" }),
	).toBeVisible();
	expect(screen.queryByRole("menuitem", { name: "Copy from…" })).toBeNull();
	await user.click(
		await screen.findByRole("menuitem", { name: "Download CSV" }),
	);

	// Assert
	expect(downloads.map((each) => each.fileName)).toEqual([
		"Z2 wind-p_max_pu.csv",
	]);
});

test("a panel under 384px shows Mean and Range, and moves Copy from… into Load's menu", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	const resize = captureResizeObservers();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");
	const footer = within(shown)
		.getByRole("button", { name: "Load CSV" })
		.closest(".border-t");
	let width = 384;
	Object.defineProperty(footer, "clientWidth", { get: () => width });
	act(() => resize());
	const terms = () =>
		within(shown)
			.getAllByRole("term")
			.map((each) => each.textContent);
	expect(terms()).toEqual(["Mean", "Min", "Max", "NaN / ±∞"]);
	expect(
		within(shown).getByRole("button", { name: "Copy from…" }),
	).toBeVisible();

	// Act
	width = 383;
	act(() => resize());

	// Assert
	await waitFor(() => expect(terms()).toEqual(["Mean", "Range"]));
	expect(statistic(shown, "Range")).toBe("0.2 – 0.8");
	expect(
		within(shown).queryByRole("button", { name: "Copy from…" }),
	).toBeNull();
	await user.click(
		within(shown).getByRole("button", { name: "More ways to load or save" }),
	);
	await user.click(await screen.findByRole("menuitem", { name: "Copy from…" }));
	expect(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	).toBeVisible();
});

test("moving over the chart shows the step's date and value alone, and highlights its row in view", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	stubPlotRect(600, 200);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	within(shown).getByRole("img", { name: "p_max_pu of Z2 wind" }).focus();
	await user.keyboard("{End}");

	// Assert
	const row = (step: string) =>
		within(shown)
			.getByTestId(gridTestId.cell(step, "timestep"))
			.closest('[role="row"]');
	await waitFor(() => expect(row("2")).toHaveClass("bg-brand-soft!"));
	expect(row("0")).not.toHaveClass("bg-brand-soft!");
	const readout = shown.querySelector('[data-slot="chart-readout"]');
	expect(readout).toHaveTextContent(/^7 Jan 2019, 02:00\s*0\.8$/);
	expect(readout).not.toHaveTextContent("p_max_pu");
});

test("the grid's selected steps shade the chart, and a selection of every step shades nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	stubPlotRect(600, 200);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	// AG Grid draws its rows after the grid itself.
	await within(shown).findByTestId(gridTestId.cell("0", "value"));
	const value = (step: string) =>
		within(shown).getByTestId(gridTestId.cell(step, "value"));
	const shade = () => shown.querySelector("[data-slot=chart-shade]");

	// Act
	await user.click(value("0"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Assert
	await waitFor(() => expect(shade()).not.toBeNull());

	// Act
	await user.keyboard("{Control>}a{/Control}");

	// Assert
	await waitFor(() => expect(shade()).toBeNull());
});

test("over a bucket of many hours the chart highlights one row, its first", async () => {
	// Arrange
	const year = Array.from({ length: 8760 }, (_, index) =>
		new Date(Date.UTC(2019, 0, 1, index))
			.toISOString()
			.slice(0, 16)
			.replace("T", " "),
	);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": year.length } } },
		timesteps: year,
	});
	const user = userEvent.setup();
	countReads(
		getGetNetworkSeriesMockHandler,
		year.map(() => 0.5),
		year,
	);
	stubPlotRect(600, 200);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	within(shown).getByRole("img", { name: "p_max_pu of Z2 wind" }).focus();
	await user.keyboard("{Home}");

	// Assert
	const highlighted = () =>
		[...shown.querySelectorAll('[role="row"].bg-brand-soft\\!')].map((row) =>
			row.getAttribute("row-id"),
		);
	await waitFor(() => expect(highlighted()).toEqual(["0"]));
});

test("a series only the draft holds opens with the draft's values and reads nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	const reads = countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { "Z1 gas": new Float64Array([0.5, 0.25, 0.75]) },
			},
		},
	});
	await open();

	// Act
	await user.click(chip("Z1 gas"));

	// Assert
	const shown = await screen.findByRole("region", { name: "Z1 gas" });
	await within(shown).findByRole("grid");
	expect(statistic(shown, "Mean")).toBe("0.5");
	expect(statistic(shown, "Max")).toBe("0.75");
	expect(reads).toHaveLength(0);
});

test("Close takes the panel away and focus back to the series' cell", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	await panel();

	// Act
	await user.click(screen.getByRole("button", { name: "Close" }));

	// Assert
	expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull();
	await waitFor(() =>
		expect(cellOf("Z2 wind", "p_max_pu")).toContainElement(
			document.activeElement as HTMLElement,
		),
	);
});

test("Enter on a chip's cell opens the panel with focus in it, and Escape hands focus back to the cell", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(cellOf("Z2 wind", "p_nom"));
	await user.keyboard("{ArrowRight}");

	// Act
	await user.keyboard("{Enter}");
	const shown = await panel();
	await waitFor(() =>
		expect(shown).toContainElement(document.activeElement as HTMLElement),
	);
	await user.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull();
	await waitFor(() =>
		expect(cellOf("Z2 wind", "p_max_pu")).toContainElement(
			document.activeElement as HTMLElement,
		),
	);
});

test("Enter on the chip of the panel already open, from the grid, takes focus back into the panel", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");
	await user.click(cellOf("Z2 wind", "p_nom"));
	expect(shown).not.toContainElement(document.activeElement as HTMLElement);

	// Act
	await user.keyboard("{ArrowRight}{Enter}");

	// Assert
	await waitFor(() =>
		expect(shown).toContainElement(document.activeElement as HTMLElement),
	);
});

test("Escape closes the panel, and in Load's menu closes only the menu", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");
	await user.click(
		within(shown).getByRole("button", { name: "More ways to load or save" }),
	);
	await screen.findByRole("menuitem", { name: "Download CSV" });

	// Act
	await user.keyboard("{Escape}");
	const kept = screen.queryByRole("region", { name: "Z2 wind" });
	await user.keyboard("{Escape}");

	// Assert
	expect(kept).not.toBeNull();
	expect(screen.queryByRole("menuitem", { name: "Download CSV" })).toBeNull();
	expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull();
});

function storeDraft(record: object) {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		...record,
	});
}

const EDITED = {
	series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
};

test("a draft's edit to a saved series shows in its values and its statistics", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft(EDITED);
	await open();

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	const values = await within(shown).findByRole("grid");
	expect(
		await within(values).findByTestId(gridTestId.cell("0", "value")),
	).toHaveTextContent("0.5");
	expect(statistic(shown, "Mean")).toBe("0.65");
});

test("a reader's series shows the writer's draft, takes no edit and says why", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft(EDITED);
	holdElsewhere("conductor.draft/gb/zonal");
	await open();
	await screen.findByText("Editing in another tab");

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	const values = await within(shown).findByRole("grid");
	const first = await within(values).findByTestId(
		gridTestId.cell("0", "value"),
	);
	expect(first).toHaveTextContent("0.5");
	expect(within(shown).getByText("Read-only")).toBeVisible();
	expect(
		within(shown).getByText("Another tab is editing this draft."),
	).toBeVisible();
	expect(within(shown).queryByRole("button", { name: "Load CSV" })).toBeNull();
	await user.dblClick(first);
	expect(within(shown).queryByRole("textbox")).toBeNull();
	await user.click(first);
	const copied: Record<string, string> = {};
	fireEvent.copy(document.activeElement ?? document.body, {
		clipboardData: {
			setData: (type: string, text: string) => {
				copied[type] = text;
			},
		},
	});
	expect(copied["text/plain"]).toBe("0.5");
});

test("an earlier version shows the saved values, whatever the draft edits", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft({ ...EDITED, seriesBaseAxis: axisFingerprint(LABELS) });
	await open(`${NETWORK}/versions/v5/components/generators`);

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	const values = await within(shown).findByRole("grid");
	expect(
		await within(values).findByTestId(gridTestId.cell("0", "value")),
	).toHaveTextContent("0.2");
	expect(statistic(shown, "Mean")).toBe("0.5");
});

test("a draft's edit made on another time axis is not laid over the series", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft({
		...EDITED,
		seriesBaseVersion: "v6",
		seriesBaseAxis: {
			count: 3,
			first: "2018-01-07 00:00",
			last: "2018-01-07 02:00",
			digest: "other",
		},
	});
	await open();

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	const values = await within(shown).findByRole("grid");
	expect(
		await within(values).findByTestId(gridTestId.cell("0", "value")),
	).toHaveTextContent("0.2");
	expect(statistic(shown, "Mean")).toBe("0.5");
});

test("a series only the draft holds as typed cells charts the static value at every other step, as its values show it", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	stubPlotRect(360, 200);
	storeDraft({
		series: { generators: { p_max_pu: { "Z1 gas": { "1": "0.5" } } } },
	});
	await open();

	// Act
	await user.click(chip("Z1 gas"));

	// Assert
	const shown = await screen.findByRole("region", { name: "Z1 gas" });
	const values = await within(shown).findByRole("grid");
	expect(
		await within(values).findByTestId(gridTestId.cell("0", "value")),
	).toHaveTextContent("1");
	const line = within(shown)
		.getByRole("img", { name: "p_max_pu of Z1 gas" })
		.querySelector('path[stroke="var(--chart-1)"]');
	const points =
		((line?.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g) ?? []).length / 2;
	expect(points).toBe(3);
});

test("Download sends results_exported for the series, tabled by its type and attribute", async () => {
	// Arrange
	const track = startUserpilot();
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	await user.click(within(shown).getByRole("button", { name: "Download CSV" }));

	// Assert
	expect(track.mock.calls).toEqual([
		["results_exported", { what: "series", table: "generator.p_max_pu" }],
	]);
});

test("Download writes signed and unbounded values as numbers", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads(getGetNetworkSeriesMockHandler, [-12.5, "-Infinity", "Infinity"]);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	await user.click(within(shown).getByRole("button", { name: "Download CSV" }));

	// Assert
	expect(await downloads[0]?.text).toBe(
		[
			'"timestep","p_max_pu [p.u.]"',
			'"2019-01-07 00:00","-12.5"',
			'"2019-01-07 01:00","-Infinity"',
			'"2019-01-07 02:00","Infinity"',
		].join("\r\n"),
	);
});

test("a read in flight says so in a status that stays once the values arrive", async () => {
	// Arrange
	const user = userEvent.setup();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkSeriesMockHandler(async () => {
			await held;
			return answer([0.2, 0.4, 0.6]);
		}),
	);
	await open();

	// Act
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	const status = within(shown).getByRole("status");
	const reading = status.textContent;
	release();
	await within(shown).findByRole("grid");

	// Assert
	expect(reading).toBe("Reading the series…");
	expect(status).toBeInTheDocument();
	expect(status).toHaveTextContent("");
});

test("a year of hourly values reaches its last step and downloads every one", async () => {
	// Arrange
	const user = userEvent.setup();
	const year = Array.from({ length: 8760 }, (_, index) =>
		new Date(Date.UTC(2019, 0, 1) + index * 3_600_000)
			.toISOString()
			.slice(0, 16)
			.replace("T", " "),
	);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 8760 } } },
		timesteps: year,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: year,
			series: {
				generators: {
					p_max_pu: { "Z2 wind": year.map((_, index) => index / 8760) },
				},
			},
		})),
	);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	const values = await within(shown).findByRole("grid");

	// Act
	await user.click(
		await within(values).findByTestId(gridTestId.cell("0", "value")),
	);
	await user.keyboard("{Control>}{ArrowDown}{/Control}");
	await user.click(within(shown).getByRole("button", { name: "Download CSV" }));

	// Assert
	expect(
		await within(values).findByTestId(gridTestId.cell("8759", "timestep")),
	).toHaveTextContent("2019-12-31 23:00");
	const lines = (await downloads[0]?.text)?.split("\r\n") ?? [];
	expect(lines).toHaveLength(8761);
	expect(lines.at(-1)).toBe(`"2019-12-31 23:00","${8759 / 8760}"`);
});

test("a time window on the chart scrolls the values to its first step, and the whole period back to the top, keeping every row", async () => {
	// Arrange
	const user = userEvent.setup();
	const days = Array.from({ length: 48 }, (_, index) =>
		new Date(Date.UTC(2019, 0, 7) + index * 3_600_000)
			.toISOString()
			.slice(0, 16)
			.replace("T", " "),
	);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 48 } } },
		timesteps: days,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: days,
			series: {
				generators: { p_max_pu: { "Z2 wind": days.map((_, index) => index) } },
			},
		})),
	);
	stubPlotRect(360, 200);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	const values = await within(shown).findByRole("grid");
	await within(values).findByTestId(gridTestId.cell("0", "value"));
	const scrolled = watchScroll();
	await user.click(within(shown).getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2019-01-08T00:00", "2019-01-08T23:00");
	await waitFor(() => expect(scrolled.at(-1) ?? 0).toBeGreaterThan(0));
	const windowed = scrolled.length;
	await user.click(screen.getByRole("button", { name: "Whole period" }));

	// Assert
	await waitFor(() => expect(scrolled.length).toBeGreaterThan(windowed));
	expect(scrolled.at(-1)).toBe(0);
	expect(
		within(values).getByTestId(gridTestId.cell("0", "value")),
	).toBeInTheDocument();
});

// The network as the latest read and a read at a named version answer it.
function networkReads(
	latest: { timesteps: string[]; version_id?: string },
	atVersion: { timesteps: string[] } | "fails",
	extra: Record<string, unknown> = {},
) {
	const network = (timesteps: string[], version_id: string) =>
		getGetNetworkResponseMock({
			project: "gb",
			name: "zonal",
			framework: "pypsa",
			version_id,
			status: "not_run",
			timesteps,
			component_counts: COUNTS,
			derived_values: [],
			results_run_id: null,
			constraints: [],
			...extra,
		});
	let failing = atVersion === "fails";
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null)
				return network(latest.timesteps, latest.version_id ?? "v7");
			if (failing)
				throw HttpResponse.json(
					{
						type: "/problems/timeout",
						title: "Timeout",
						status: 504,
						detail: "The network did not answer in time.",
					},
					{
						status: 504,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return network(
				atVersion === "fails" ? latest.timesteps : atVersion.timesteps,
				asked,
			);
		}),
	);
	return { recover: () => (failing = false) };
}

const DRAFT_ONLY = {
	values: {
		generators: { p_max_pu: { "Z1 gas": new Float64Array([0.5, 0.25, 0.75]) } },
	},
};

test("a series only the draft holds runs along the time axis of the version the grid shows", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	networkReads(
		{ timesteps: ["2020-06-01 00:00", "2020-06-01 01:00", "2020-06-01 02:00"] },
		{ timesteps: LABELS },
	);
	storeDraft(DRAFT_ONLY);
	await open();

	// Act
	await user.click(chip("Z1 gas"));

	// Assert
	const shown = await screen.findByRole("region", { name: "Z1 gas" });
	const values = await within(shown).findByRole("grid");
	expect(
		await within(values).findByTestId(gridTestId.cell("0", "timestep")),
	).toHaveTextContent("2019-01-07 00:00");
});

test("a series only the draft holds says so when its version's time axis cannot be read, and Try again reads it", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft(DRAFT_ONLY);
	const failing = networkReads({ timesteps: LABELS }, "fails");
	await open();

	// Act
	await user.click(chip("Z1 gas"));
	const shown = await screen.findByRole("region", { name: "Z1 gas" });
	const alert = await within(shown).findByRole("alert");
	failing.recover();
	await user.click(within(alert).getByRole("button", { name: "Try again" }));

	// Assert
	expect(alert).toHaveTextContent("The network did not answer in time.");
	expect(await within(shown).findByRole("grid")).toBeInTheDocument();
});

test("an output's panel reopened after the version is solved again shows the latest run's values", async () => {
	// Arrange
	const user = userEvent.setup();
	const solved = (resultsRunId: string) =>
		arrange({
			fields: { generators: FIELDS },
			rows: { generators: GENERATORS },
			outputs: { generators: SOLVED },
			columns: { generators: FIELDS.map((each) => each.name) },
			status: "succeeded",
			resultsRunId,
			timesteps: LABELS,
		});
	solved("run00000000");
	const first = countReads(getGetNetworkOutputSeriesMockHandler, [1, 2, 3]);
	const { queryClient } = await open();
	await user.click(chip("Z2 wind", "p"));
	await within(await panel()).findByRole("grid", { name: "Values of p" });
	await user.click(screen.getByRole("button", { name: "Close" }));
	solved("run12345678");
	const second = countReads(
		getGetNetworkOutputSeriesMockHandler,
		[100, 200, 300],
	);
	await queryClient.invalidateQueries();

	// Act
	await user.click(chip("Z2 wind", "p"));

	// Assert
	const shown = await panel();
	await within(shown).findByText(
		wholeText("p · MW · Output of run run12345, version 3 · 3 hourly steps"),
	);
	await within(shown).findByRole("grid", { name: "Values of p" });
	expect(statistic(shown, "Max")).toBe("300");
	expect(first).toHaveLength(1);
	expect(second).toHaveLength(1);
});

test("an output's hover card shows the latest run's figures, and its panel then sends no second read", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	const reads = countReads(
		getGetNetworkOutputSeriesMockHandler,
		[100, 200, 300],
	);
	await open();
	await user.hover(chip("Z2 wind", "p"));
	const card = await waitFor(() => {
		const found = document.querySelector<HTMLElement>(
			"[data-slot=series-card]",
		);
		expect(found).not.toBeNull();
		return found as HTMLElement;
	});
	await within(card).findByText("200", { selector: "dd" });

	// Act
	await user.click(chip("Z2 wind", "p"));

	// Assert
	const shown = await panel();
	await within(shown).findByRole("grid", { name: "Values of p" });
	expect(statistic(shown, "Max")).toBe("300");
	expect(reads).toHaveLength(1);
});

test("an output's hover card reads the network at the rows' version, though the network has moved past it", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler, [100, 200, 300]);
	networkReads(
		{ timesteps: ["2019-01-08 00:00"], version_id: "v8" },
		{ timesteps: LABELS },
		{ status: "succeeded", results_run_id: "run12345678" },
	);
	await open();

	// Act
	await user.hover(chip("Z2 wind", "p"));

	// Assert
	const card = await waitFor(() => {
		const found = document.querySelector<HTMLElement>(
			"[data-slot=series-card]",
		);
		expect(found).not.toBeNull();
		return found as HTMLElement;
	});
	await within(card).findByText("200", { selector: "dd" });
});

test("an output whose run cannot be read still shows its values", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler, [100, 200, 300]);
	networkReads({ timesteps: LABELS }, "fails", {
		status: "succeeded",
		results_run_id: "run12345678",
	});
	await open();

	// Act
	await user.click(chip("Z2 wind", "p"));

	// Assert
	const shown = await panel();
	expect(
		await within(shown).findByRole("grid", { name: "Values of p" }),
	).toBeInTheDocument();
	expect(
		within(shown).getByText(wholeText("p · MW · 3 hourly steps")),
	).toBeVisible();
});

test("Close hands focus back to the chip's cell, after another cell took it", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	await panel();
	await user.click(cellOf("Z1 gas", "p_nom"));

	// Act
	await user.click(screen.getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() =>
		expect(cellOf("Z2 wind", "p_max_pu")).toContainElement(
			document.activeElement as HTMLElement,
		),
	);
});

test("an axis whose steps are not all an hour apart does not read as hourly", async () => {
	// Arrange
	const user = userEvent.setup();
	const uneven = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 03:00"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: uneven,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: uneven,
			series: { generators: { p_max_pu: { "Z2 wind": [0.1, 0.2, 0.3] } } },
		})),
	);
	await open();

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	await within(shown).findByRole("grid");
	expect(
		within(shown).getByText(wholeText("p_max_pu · p.u. · 3 steps")),
	).toBeVisible();
});

test("the panel closes when the draft removes its series", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	await within(await panel()).findByRole("grid");

	// Act
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
			(part, at) => removeSeries(part, at, true),
		);
	});

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull(),
	);
	expect(
		screen
			.getByRole("grid", { name: "Generators" })
			.contains(document.activeElement),
	).toBe(true);
});

test("a series the draft removes shows the static value in its cell, not a chip", async () => {
	// Arrange
	countReads();
	storeDraft({
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});

	// Act
	await open();

	// Assert
	const held = cellOf("Z2 wind", "p_max_pu");
	expect(held).not.toHaveTextContent("Series ·");
	expect(within(held).queryByRole("button", { name: /^Series ·/ })).toBeNull();
});

test("a removal the draft made on another version leaves the shown version's series in its cell", async () => {
	// Arrange
	countReads();
	storeDraft({
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
		seriesBaseVersion: "v6",
	});

	// Act
	await open();

	// Assert
	expect(
		within(cellOf("Z2 wind", "p_max_pu")).getByRole("button", {
			name: /^Series ·/,
		}),
	).toBeVisible();
});

test("Close leaves focus in the grid, and filters as they are, when the chip's row is filtered out", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	await panel();
	await user.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"gas",
	);
	await waitFor(() => expect(queryCellOf("Z2 wind", "name")).toBeNull());

	// Act
	await user.click(screen.getByRole("button", { name: "Close" }));
	await user.clear(screen.getByRole("searchbox", { name: "Filter rows" }));
	await findCellOf("Z2 wind", "name");

	// Assert
	expect(cellOf("Z2 wind", "p_max_pu").contains(document.activeElement)).toBe(
		false,
	);
});

// A network that Save moves from v7 to v8, whose index then lists Z1 gas's series; the
// PATCH writes, fails, or changes nothing, and `gate` holds the v8 index back.
// `serve` is the version the network moves to, which another writer can take past the
// one the save wrote.
function arrangeSave(
	outcome: "writes" | "fails" | "unchanged",
	gate: Promise<void> = Promise.resolve(),
	serve = "v8",
) {
	let current = "v7";
	const network = () =>
		getGetNetworkResponseMock({
			project: "gb",
			name: "zonal",
			framework: "pypsa",
			version_id: current,
			status: "not_run",
			timesteps: LABELS,
			component_counts: COUNTS,
			derived_values: [],
			results_run_id: null,
			constraints: [],
		});
	server.use(
		getGetNetworkMockHandler(() => network()),
		getListComponentsMockHandler(() => ({
			version_id: current,
			items: GENERATORS,
			total: GENERATORS.length,
			limit: null,
			offset: 0,
			outputs: { status: "not_run", values: {}, series: {} },
		})),
		getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? current;
			if (at !== "v7") await gate;
			return {
				version_id: at,
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": 3,
							...(at === "v7" ? {} : { "Z1 gas": 3 }),
						},
					},
				},
			};
		}),
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const at = new URL(request.url).searchParams.get("version") ?? current;
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: at === "v7" ? {} : { "Z1 gas": [0.5, 0.25, 0.75] },
					},
				},
			};
		}),
		getUpdateNetworkSeriesMockHandler(() => {
			if (outcome === "fails")
				throw HttpResponse.json(
					{
						type: "/problems/internal",
						title: "Internal",
						status: 500,
						detail: "The save failed.",
					},
					{
						status: 500,
						headers: { "content-type": "application/problem+json" },
					},
				);
			if (outcome === "writes") current = serve;
			return {
				version_id: outcome === "writes" ? "v8" : current,
				version_number: outcome === "writes" ? 4 : 3,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: outcome === "writes",
				changed: [],
				unchanged: [],
			};
		}),
	);
}

async function openDraftOnly(user: ReturnType<typeof userEvent.setup>) {
	storeDraft(DRAFT_ONLY);
	await open();
	await user.click(chip("Z1 gas"));
	const shown = await screen.findByRole("region", { name: "Z1 gas" });
	await within(shown).findByRole("grid");
	return shown;
}

async function saveVersion(user: ReturnType<typeof userEvent.setup>) {
	await user.click(await screen.findByRole("button", { name: "Save version" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await user.click(dialog.getByRole("button", { name: "Save v4" }));
	return dialog;
}

test("a series only the draft holds stays open while Save writes it into a new version", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSave("writes");
	await openDraftOnly(user);

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await waitFor(() =>
		expect(
			within(cellOf("Z1 gas", "p_max_pu")).queryByText("Edited in your draft"),
		).toBeNull(),
	);
	const shown = screen.getByRole("region", { name: "Z1 gas" });
	expect(
		await within(shown).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
	expect(statistic(shown, "Mean")).toBe("0.5");
}, 15_000);

test("a panel open through a save shows the network's newest version when it has moved past the one the save wrote", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSave("writes", Promise.resolve(), "v9");
	const shown = await openDraftOnly(user);

	// Act
	await saveVersion(user);

	// Assert
	expect(
		await within(shown).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
	expect(statistic(shown, "Mean")).toBe("0.5");
}, 15_000);

test("while a save lands, the panel shows it is reading, not an earlier read's failure", async () => {
	// Arrange
	const user = userEvent.setup();
	let release = () => {};
	arrangeSave(
		"writes",
		new Promise<void>((resolve) => {
			release = resolve;
		}),
	);
	// The panel reads at v7 and fails; the save reads the latest, unnamed.
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") === "v7")
				throw HttpResponse.json(
					{
						type: "/problems/timeout",
						title: "Timeout",
						status: 504,
						detail: "The server did not answer in time.",
					},
					{
						status: 504,
						headers: { "content-type": "application/problem+json" },
					},
				);
			const at = new URL(request.url).searchParams.get("version") ?? "v7";
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": at === "v7" ? [0.2, 0.4, 0.8] : [0.5, 0.5, 0.8],
						},
					},
				},
			};
		}),
	);
	storeDraft(EDITED);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("alert");

	// Act
	await saveVersion(user);
	await within(shown).findByText("Reading the series…");
	const failed = within(shown).queryByRole("alert");
	release();

	// Assert
	expect(failed).toBeNull();
	expect(await within(shown).findByRole("grid")).toBeInTheDocument();
}, 15_000);

test("a panel whose series goes while focus is in it, over a grid that shows no row, hands focus to Add", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");
	await user.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"zzz",
	);
	await waitFor(() => expect(queryCellOf("Z1 gas", "name")).toBeNull());
	await user.click(within(shown).getByRole("heading", { name: "Z2 wind" }));

	// Act
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
			(part, at) => removeSeries(part, at, true),
		);
	});

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull(),
	);
	expect(document.activeElement).toBe(
		screen.getByRole("button", { name: "Add generator" }),
	);
});

test("while Save lands, the panel reads afresh and offers no Download until the new version's values arrive", async () => {
	// Arrange
	const user = userEvent.setup();
	let release = () => {};
	arrangeSave(
		"writes",
		new Promise<void>((resolve) => {
			release = resolve;
		}),
	);
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? "v7";
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": at === "v7" ? [0.2, "NaN", 0.8] : [0.5, 0.5, 0.8],
						},
					},
				},
			};
		}),
	);
	storeDraft(EDITED);
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	await saveVersion(user);
	await waitFor(() =>
		expect(
			within(cellOf("Z2 wind", "p_max_pu")).queryByText("Edited in your draft"),
		).toBeNull(),
	);
	const reading = within(shown).queryByText("Reading the series…");
	const offered = within(shown).queryByRole("button", { name: "Download CSV" });
	release();

	// Assert
	expect(reading).not.toBeNull();
	expect(offered).toBeNull();
	await waitFor(() =>
		expect(
			within(shown).getByRole("button", { name: "Download CSV" }),
		).toBeVisible(),
	);
	expect(statistic(shown, "Mean")).toBe("0.6");
}, 15_000);

test("after a save that fails, a series only the draft holds that the draft then drops closes the panel", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSave("fails");
	await openDraftOnly(user);
	const dialog = await saveVersion(user);
	await dialog.findByRole("alert");

	// Act
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z1 gas" },
			(part, at) => removeSeries(part, at, false),
		);
	});

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull(),
	);
}, 15_000);

test("after a save that changes nothing, a series it cleared from the draft closes the panel", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSave("unchanged");
	await openDraftOnly(user);

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull(),
	);
}, 15_000);

test("Close leaves focus where it is when the output's column is hidden", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler, [100, 200, 300]);
	await open();
	await user.click(chip("Z2 wind", "p"));
	await within(await panel()).findByRole("grid");
	const toggleP = async () => {
		await user.click(screen.getByRole("button", { name: /^Columns/ }));
		await user.click(
			within(await screen.findByRole("dialog", { name: "Columns" })).getByRole(
				"checkbox",
				{ name: "Show P" },
			),
		);
		await user.keyboard("{Escape}");
	};
	await toggleP();

	// Act
	await user.click(screen.getByRole("button", { name: "Close" }));
	await toggleP();
	await findCellOf("Z2 wind", "p");

	// Assert
	expect(cellOf("Z2 wind", "p").contains(document.activeElement)).toBe(false);
});

test("a save's wait holds while the network has moved past the version the panel can show", async () => {
	// Arrange
	const user = userEvent.setup();
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let latest = "v7";
	let rowReadsAfterSave = 0;
	const network = (version_id: string) =>
		getGetNetworkResponseMock({
			project: "gb",
			name: "zonal",
			framework: "pypsa",
			version_id,
			status: "not_run",
			timesteps: LABELS,
			component_counts: COUNTS,
			derived_values: [],
			results_run_id: null,
			constraints: [],
		});
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			network(new URL(request.url).searchParams.get("version") ?? latest),
		),
		getListComponentsMockHandler(() => {
			let version_id = latest;
			if (latest !== "v7") {
				rowReadsAfterSave += 1;
				version_id = rowReadsAfterSave === 1 ? "v8" : "v9";
			}
			return {
				version_id,
				items: GENERATORS,
				total: GENERATORS.length,
				limit: null,
				offset: 0,
				outputs: { status: "not_run", values: {}, series: {} },
			};
		}),
		getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			if (at === "v9") await gate;
			return {
				version_id: at,
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": 3,
							...(at === "v7" ? {} : { "Z1 gas": 3 }),
						},
					},
				},
			};
		}),
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu:
							at === "v7"
								? {}
								: {
										"Z1 gas": at === "v8" ? [0.1, 0.1, 0.1] : [0.5, 0.25, 0.75],
									},
					},
				},
			};
		}),
		getUpdateNetworkSeriesMockHandler(() => {
			latest = "v9";
			return {
				version_id: "v8",
				version_number: 4,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: true,
				changed: [],
				unchanged: [],
			};
		}),
	);
	const shown = await openDraftOnly(user);

	// Act
	await saveVersion(user);
	await waitFor(() => expect(rowReadsAfterSave).toBeGreaterThanOrEqual(1));
	await new Promise((resolve) => setTimeout(resolve, 300));
	const offered = within(shown).queryByRole("button", { name: "Download CSV" });
	release();

	// Assert
	expect(offered).toBeNull();
	expect(
		await within(shown).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
	expect(statistic(shown, "Mean")).toBe("0.5");
}, 15_000);

test("an earlier version's panel shows its values while a save of the draft lands", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open(`${NETWORK}/versions/v5/components/generators`);
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");

	// Act
	act(() => {
		useSaveVersion.getState().setSaving(draftKey("gb", "zonal"));
	});
	act(() => {
		useSaveVersion.getState().settleSave(draftKey("gb", "zonal"), "v8");
	});

	// Assert
	expect(
		await within(shown).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
	expect(within(shown).queryByText("Reading the series…")).toBeNull();
});

// The save renames Z2 wind to Z2 big wind, as v8.
function serveRename() {
	let latest = "v7";
	const renamed = GENERATORS.map((each) =>
		each.name === "Z2 wind" ? { ...each, name: "Z2 big wind" } : each,
	);
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? latest,
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			}),
		),
		getListComponentsMockHandler(() => ({
			version_id: latest,
			items: latest === "v7" ? GENERATORS : renamed,
			total: GENERATORS.length,
			limit: null,
			offset: 0,
			outputs: { status: "not_run", values: {}, series: {} },
		})),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				series: {
					generators: {
						p_max_pu: { [at === "v7" ? "Z2 wind" : "Z2 big wind"]: 3 },
					},
				},
			};
		}),
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: {
							[at === "v7" ? "Z2 wind" : "Z2 big wind"]: [0.2, 0.4, 0.6],
						},
					},
				},
			};
		}),
		getEditComponentsWithJsonMockHandler(() => {
			latest = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
}

test("a series whose component the save renames stays open under its new name", async () => {
	// Arrange
	const user = userEvent.setup();
	serveRename();
	storeDraft({
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z2 wind",
				patch: { name: "Z2 big wind" },
				before: { name: "Z2 wind" },
			},
		],
	});
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await screen.findByRole("region", { name: "Z2 big wind" });
	await within(shown).findByRole("grid");

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await findCellOf("Z2 big wind", "name");
	expect(
		await within(
			screen.getByRole("region", { name: "Z2 big wind" }),
		).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
}, 15_000);
test("a series whose component is renamed after its panel opened stays open under the new name once saved", async () => {
	// Arrange
	const user = userEvent.setup();
	let latest = "v7";
	const renamed = GENERATORS.map((each) =>
		each.name === "Z2 wind" ? { ...each, name: "Z2 big wind" } : each,
	);
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? latest,
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			}),
		),
		getListComponentsMockHandler(() => ({
			version_id: latest,
			items: latest === "v7" ? GENERATORS : renamed,
			total: GENERATORS.length,
			limit: null,
			offset: 0,
			outputs: { status: "not_run", values: {}, series: {} },
		})),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				series: {
					generators: {
						p_max_pu: { [at === "v7" ? "Z2 wind" : "Z2 big wind"]: 3 },
					},
				},
			};
		}),
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: {
							[at === "v7" ? "Z2 wind" : "Z2 big wind"]: [0.2, 0.4, 0.6],
						},
					},
				},
			};
		}),
		getEditComponentsWithJsonMockHandler(() => {
			latest = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	await open();
	await user.click(chip("Z2 wind"));
	const first = await screen.findByRole("region", { name: "Z2 wind" });
	await within(first).findByRole("grid");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				{
					op: "update",
					type: "generators",
					name: "Z2 wind",
					patch: { name: "Z2 big wind" },
					before: { name: "Z2 wind" },
				},
			],
		}));
	});

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await findCellOf("Z2 big wind", "name");
	expect(
		await within(
			screen.getByRole("region", { name: "Z2 big wind" }),
		).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
}, 15_000);

test("saving the component whose series panel is open keeps the panel and its tick on the saved row", async () => {
	// Arrange
	const user = userEvent.setup();
	let latest = "v7";
	const created = generator("Z9 new", { bus: "Z9", p_nom: 10 });
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? latest,
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			}),
		),
		getListComponentsMockHandler(() => ({
			version_id: latest,
			items: latest === "v7" ? GENERATORS : [...GENERATORS, created],
			total: GENERATORS.length,
			limit: null,
			offset: 0,
			outputs: { status: "not_run", values: {}, series: {} },
		})),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				series: {
					generators: {
						p_max_pu: { "Z2 wind": 3, ...(at === "v7" ? {} : { "Z9 new": 3 }) },
					},
				},
			};
		}),
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": [0.2, 0.4, 0.6],
							...(at === "v7" ? {} : { "Z9 new": [0.5, 0.5, 0.5] }),
						},
					},
				},
			};
		}),
		getEditComponentsWithJsonMockHandler(() => {
			latest = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
		getEditComponentsWithFormDataMockHandler(() => {
			latest = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	storeDraft({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 new",
				id: "c1",
				body: { bus: "Z9", p_nom: 10 },
			},
		],
		values: {
			generators: { p_max_pu: { "Z9 new": new Float64Array([0.5, 0.5, 0.5]) } },
		},
	});
	await open();
	await user.click(checkboxOf("Z9 new"));
	await user.click(chip("Z9 new"));
	const shown = await screen.findByRole("region", { name: "Z9 new" });
	await within(shown).findByRole("grid");

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await waitFor(() => expect(latest).toBe("v8"));
	expect(
		await within(
			await screen.findByRole("region", { name: "Z9 new" }),
		).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
	await waitFor(() =>
		expect(
			checkboxOf("Z9 new").closest("[row-id]")?.getAttribute("row-id"),
		).toBe("Z9 new"),
	);
	expect(checkboxOf("Z9 new")).toBeChecked();
}, 15_000);

test("saving a component renamed since its series panel opened keeps the panel on the saved row", async () => {
	// Arrange
	const user = userEvent.setup();
	let latest = "v7";
	const created = generator("Z9 renamed", { bus: "Z9", p_nom: 10 });
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? latest,
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			}),
		),
		getListComponentsMockHandler(() => ({
			version_id: latest,
			items: latest === "v7" ? GENERATORS : [...GENERATORS, created],
			total: GENERATORS.length,
			limit: null,
			offset: 0,
			outputs: { status: "not_run", values: {}, series: {} },
		})),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": 3,
							...(at === "v7" ? {} : { "Z9 renamed": 3 }),
						},
					},
				},
			};
		}),
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const at = new URL(request.url).searchParams.get("version") ?? latest;
			return {
				version_id: at,
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: {
							"Z2 wind": [0.2, 0.4, 0.6],
							...(at === "v7" ? {} : { "Z9 renamed": [0.5, 0.5, 0.5] }),
						},
					},
				},
			};
		}),
		getEditComponentsWithJsonMockHandler(() => {
			latest = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
		getEditComponentsWithFormDataMockHandler(() => {
			latest = "v8";
			return { version_id: "v8", components: [], warnings: [], removed: [] };
		}),
	);
	storeDraft({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 new",
				id: "c1",
				body: { bus: "Z9", p_nom: 10 },
			},
		],
		values: {
			generators: { p_max_pu: { "Z9 new": new Float64Array([0.5, 0.5, 0.5]) } },
		},
	});
	await open();
	await user.click(chip("Z9 new"));
	const shown = await screen.findByRole("region", { name: "Z9 new" });
	await within(shown).findByRole("grid");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: draft.entries.map((entry) =>
				entry.op === "create" ? { ...entry, name: "Z9 renamed" } : entry,
			),
		}));
	});
	await within(
		await screen.findByRole("region", { name: "Z9 renamed" }),
	).findByRole("grid");

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await waitFor(() => expect(latest).toBe("v8"));
	expect(
		await within(
			await screen.findByRole("region", { name: "Z9 renamed" }),
		).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
}, 15_000);

test("a series whose component is renamed in the grid after its panel opened stays open once the save lands", async () => {
	// Arrange
	const user = userEvent.setup();
	serveRename();
	await open();
	await user.click(chip("Z2 wind"));
	await within(await panel()).findByRole("grid");
	await act(async () => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				{
					op: "update",
					type: "generators",
					name: "Z2 wind",
					patch: { name: "Z2 big wind" },
					before: { name: "Z2 wind" },
				},
			],
		}));
		await draftsSettled();
	});

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Save a new version" }),
		).toBeNull(),
	);
	await findCellOf("Z2 big wind", "name");
	expect(
		await within(
			screen.getByRole("region", { name: "Z2 big wind" }),
		).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
}, 15_000);

test("a series only the draft holds on another time axis says the draft needs re-applying, and offers no Download", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft({
		...DRAFT_ONLY,
		seriesBaseVersion: "v6",
		seriesBaseAxis: {
			count: 3,
			first: "2018-01-07 00:00",
			last: "2018-01-07 02:00",
			digest: "other",
		},
	});
	await open();

	// Act
	await user.click(chip("Z1 gas"));

	// Assert
	const shown = await screen.findByRole("region", { name: "Z1 gas" });
	expect(
		await within(shown).findByText(
			"Your draft holds this series on another time axis. Move your changes to the latest version to see it.",
		),
	).toBeVisible();
	expect(
		within(shown).queryByRole("button", { name: "Download CSV" }),
	).toBeNull();
	expect(within(shown).queryByRole("grid")).toBeNull();
});

test("a series only the draft holds on another version of the same time axis says so, not that the axis differs", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft({
		...DRAFT_ONLY,
		baseVersion: "v6",
		seriesBaseVersion: "v6",
		seriesBaseAxis: axisFingerprint(LABELS),
	});
	await open();

	// Act
	await user.click(chip("Z1 gas"));

	// Assert
	const shown = await screen.findByRole("region", { name: "Z1 gas" });
	expect(
		await within(shown).findByText(
			"Your draft holds this series on another version. Move your changes to the latest version to see it.",
		),
	).toBeVisible();
	expect(within(shown).queryByText(/another time axis/)).toBeNull();
});

test("a reader's series held on another version says so, and offers Take over, not Move changes", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeDraft({
		...DRAFT_ONLY,
		baseVersion: "v6",
		seriesBaseVersion: "v6",
		seriesBaseAxis: axisFingerprint(LABELS),
	});
	holdElsewhere("conductor.draft/gb/zonal");
	await open();
	await screen.findByText("Editing in another tab");

	// Act
	await user.click(chip("Z1 gas"));

	// Assert
	const shown = within(await screen.findByRole("region", { name: "Z1 gas" }));
	expect(
		await shown.findByText("The draft holds this series on another version."),
	).toBeVisible();
	expect(shown.getByRole("button", { name: "Take over" })).toBeVisible();
	expect(shown.queryByRole("button", { name: "Move changes…" })).toBeNull();
});

// Another tab that holds the network's lock, and answers a Take over by letting go.
function writerElsewhere() {
	const key = "gb/zonal";
	let letGo = () => {};
	void anotherTab()
		.locks.request(
			`conductor.draft/${key}`,
			() =>
				new Promise<void>((resolve) => {
					letGo = resolve;
				}),
		)
		.catch(() => undefined);
	const channel = new BroadcastChannel("conductor.drafts");
	channel.onmessage = ({ data }) => {
		if (data?.kind !== "release" || data.key !== key) return;
		channel.postMessage({ kind: "releasing", key, id: data.id });
		channel.postMessage({ kind: "released", key, id: data.id });
		letGo();
	};
	onTestFinished(() => channel.close());
}

test("Take over in the panel sends draft_taken_over from the series panel", async () => {
	// Arrange
	const user = userEvent.setup();
	const track = startUserpilot();
	countReads();
	storeDraft({
		...DRAFT_ONLY,
		baseVersion: "v6",
		seriesBaseVersion: "v6",
		seriesBaseAxis: axisFingerprint(LABELS),
	});
	writerElsewhere();
	await open();
	await screen.findByText("Editing in another tab");
	await user.click(chip("Z1 gas"));
	const shown = within(await screen.findByRole("region", { name: "Z1 gas" }));

	// Act
	await user.click(await shown.findByRole("button", { name: "Take over" }));

	// Assert
	await waitFor(() =>
		expect(
			track.mock.calls.filter(([event]) => event === "draft_taken_over"),
		).toEqual([["draft_taken_over", { from: "series_panel" }]]),
	);
});

test("a save whose new version cannot be read ends the panel's wait", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSave("writes");
	const failing = () =>
		HttpResponse.json(
			{
				type: "/problems/unavailable",
				title: "Unavailable",
				status: 503,
				detail: "The server is busy.",
			},
			{ status: 503, headers: { "content-type": "application/problem+json" } },
		);
	let saved = false;
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			saved = true;
			return {
				version_id: "v8",
				version_number: 4,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: true,
				changed: [],
				unchanged: [],
			};
		}),
	);
	await openDraftOnly(user);
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			if (saved && new URL(request.url).searchParams.get("version") === null)
				throw failing();
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: new URL(request.url).searchParams.get("version") ?? "v7",
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			});
		}),
		getListComponentsMockHandler(() => {
			if (saved) throw failing();
			return {
				version_id: "v7",
				items: GENERATORS,
				total: GENERATORS.length,
				limit: null,
				offset: 0,
				outputs: { status: "not_run", values: {}, series: {} },
			};
		}),
	);

	// Act
	await saveVersion(user);

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Reading the series…")).toBeNull(),
	);
}, 15_000);

test("a save whose new version cannot be read leaves the panel showing that failure, not the earlier version's values", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSave("writes");
	const failing = () =>
		HttpResponse.json(
			{
				type: "/problems/bad-request",
				title: "Bad request",
				status: 400,
				detail: "The rows could not be read.",
			},
			{ status: 400, headers: { "content-type": "application/problem+json" } },
		);
	let saved = false;
	server.use(
		getUpdateNetworkSeriesMockHandler(() => {
			saved = true;
			return {
				version_id: "v8",
				version_number: 4,
				title: "A version",
				created_at: "2026-11-20T09:30:00Z",
				created: true,
				changed: [],
				unchanged: [],
			};
		}),
	);
	storeDraft(EDITED);
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	await within(await panel()).findByRole("grid");
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: saved ? "v8" : "v7",
				status: "not_run",
				timesteps: LABELS,
				component_counts: COUNTS,
				derived_values: [],
				results_run_id: null,
				constraints: [],
			}),
		),
		getListComponentsMockHandler(() => {
			if (saved) throw failing();
			return {
				version_id: "v7",
				items: GENERATORS,
				total: GENERATORS.length,
				limit: null,
				offset: 0,
				outputs: { status: "not_run", values: {}, series: {} },
			};
		}),
	);

	// Act
	await saveVersion(user);

	// Assert
	await screen.findByText("Generators could not be read");
	const shown = await panel();
	expect(
		await within(shown).findByRole("button", { name: "Try again" }),
	).toBeVisible();
	expect(
		within(shown).queryByRole("button", { name: "Download CSV" }),
	).toBeNull();
}, 15_000);

test("a save the page sees settle at the version its rows already show ends the panel's wait", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	act(() => {
		useSaveVersion.getState().setSaving(draftKey("gb", "zonal"));
	});
	await user.click(chip("Z2 wind"));
	const shown = await panel();

	// Act
	act(() => {
		useSaveVersion.getState().settleSave(draftKey("gb", "zonal"), "v7");
	});

	// Assert
	expect(
		await within(shown).findByRole("button", { name: "Download CSV" }),
	).toBeVisible();
});

test("an output's panel closes when the draft edits its row, as its chip goes", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: FIELDS.map((each) => each.name) },
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler, [100, 200, 300]);
	await open();
	await user.click(chip("Z2 wind", "p"));
	await within(await panel()).findByRole("grid");

	// Act
	await user.dblClick(cellOf("Z2 wind", "p_nom"));
	await user.keyboard("{Control>}a{/Control}1000{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull(),
	);
});

test("a series of one step reads as one step", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 1 } } },
		timesteps: ["2019-01-07 00:00"],
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: ["2019-01-07 00:00"],
			series: { generators: { p_max_pu: { "Z2 wind": [0.4] } } },
		})),
	);
	await open();

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const shown = await panel();
	await within(shown).findByRole("grid");
	expect(
		within(shown).getByText(wholeText("p_max_pu · p.u. · 1 hourly step")),
	).toBeVisible();
});
