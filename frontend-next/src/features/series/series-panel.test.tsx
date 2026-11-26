import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkOutputSeriesMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { seriesQueryOptions } from "@/features/series/series-read";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";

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
): NetworkSeries {
	return {
		version_id: "v7",
		timesteps: LABELS,
		series: { generators: { [attribute]: { "Z2 wind": values } } },
	};
}

// Each read the panel sends, by path and query.
function countReads(
	handler = getGetNetworkSeriesMockHandler,
	values: NetworkSeries["series"][string][string][string] = [0.2, "NaN", 0.8],
) {
	const reads: URL[] = [];
	server.use(
		handler(({ request }) => {
			const url = new URL(request.url);
			reads.push(url);
			return answer(values, url.searchParams.get("attribute") ?? "");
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
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return shown;
}

const chip = (row: string, column = "p_max_pu") =>
	within(screen.getByTestId(gridTestId.cell(row, column))).getByRole("button", {
		name: /^Series · \d+ steps$/,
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
		within(shown).getByText("p_max_pu · p.u. · 3 hourly steps"),
	).toBeVisible();
	const values = await within(shown).findByRole("grid", {
		name: "Values of p_max_pu",
	});
	expect(statistic(shown, "Length")).toBe("3");
	expect(statistic(shown, "Min")).toBe("0.2");
	expect(statistic(shown, "Max")).toBe("0.8");
	expect(statistic(shown, "Mean")).toBe("0.5");
	expect(statistic(shown, "NaN")).toBe("1");
	expect(statistic(shown, "±Infinity")).toBe("0");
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
	expect(within(shown).getByText("p_max_pu · p.u. · Version 3")).toBeVisible();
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
		within(shown).getByText("p · MW · Output of run run12345, version 3"),
	).toBeVisible();
	expect(within(shown).getByText("An output is read-only.")).toBeVisible();
	await within(shown).findByRole("grid", { name: "Values of p" });
	expect(statistic(shown, "Max")).toBe("300");
	expect(outputs).toHaveLength(1);
	expect(inputs).toHaveLength(0);
});

test("a failed read shows the server's detail, and Retry reads it again", async () => {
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
	await user.click(within(alert).getByRole("button", { name: "Retry" }));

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
	await user.click(within(shown).getByRole("button", { name: "Download" }));
	await user.click(await screen.findByRole("menuitem", { name: "CSV" }));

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

test("Close takes the panel away and focus back to the grid", async () => {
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
	expect(
		document.activeElement?.closest('[role="grid"], [role="grid"]'),
	).not.toBeNull();
});

test("Escape closes the panel, and in the Download menu closes only the menu", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(chip("Z2 wind"));
	const shown = await panel();
	await within(shown).findByRole("grid");
	await user.click(within(shown).getByRole("button", { name: "Download" }));
	await screen.findByRole("menuitem", { name: "CSV" });

	// Act
	await user.keyboard("{Escape}");
	const kept = screen.queryByRole("region", { name: "Z2 wind" });
	await user.keyboard("{Escape}");

	// Assert
	expect(kept).not.toBeNull();
	expect(screen.queryByRole("menuitem", { name: "CSV" })).toBeNull();
	expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull();
});
