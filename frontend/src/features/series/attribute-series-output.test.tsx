import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkResultsMockHandler,
	getGetNetworkVersionMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { captureDownloads } from "#/test/download";
import { component, componentPage, network, version } from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, waitFor } from "#/test/render";
import { arrangeSeries, LABELS, serveTypeSeries } from "#/test/series";
import { server } from "#/test/server";
import {
	forgetLoadedSeriesDrafts,
	writeSeriesDraft,
} from "./series-draft-store";

const SET =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series";

const OUTPUT = `${SET}?attribute=p&version=v-10`;

const RUN = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";

const downloads = captureDownloads();

async function cell(row: number, component: string) {
	return screen.findByTestId(gridTestId.cell(String(row), component));
}

async function renderOutput(initialLocation = OUTPUT) {
	const rendered = await renderWithRouter({ initialLocation });
	await screen.findByRole("heading", { level: 1, name: "p" });
	return rendered;
}

// v-10 is a solve's output version; the network has moved on to v-11. An output is
// never in the series reads, so one there fails the test.
function arrangeSolvedVersion() {
	arrangeSeries({ version: "v-11" });
	const reads = {
		results: [] as (string | null)[],
		components: [] as (string | null)[],
		series: 0,
	};
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			network("Iberia 2035", "iberia-base", {
				version_id: new URL(request.url).searchParams.get("version") ?? "v-11",
				timesteps: LABELS,
				component_counts: { generators: 3 },
			}),
		),
		getListComponentsMockHandler(({ request }) => {
			reads.components.push(new URL(request.url).searchParams.get("version"));
			return componentPage([
				component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
				component("Generator", "ES1-ccgt", { bus: "ES1", p_set: 300 }),
				component("Generator", "ES1-wind", { bus: "ES1" }),
			]);
		}),
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.results.push(new URL(request.url).searchParams.get("version"));
			return {
				version_id: "v-10",
				authoring_run_id: RUN,
				objective: 1,
				snapshots: LABELS,
				outputs: {
					generators: {
						p: { "ES1-solar": [10, 20, 30], "ES1-ccgt": [1, 2, 3] },
					},
				},
			};
		}),
		getGetNetworkVersionMockHandler(
			version(10, "Results of run 3f2a91c4", {
				version_id: "v-10",
				authoring_run_id: RUN,
			}),
		),
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			if (new URL(request.url).searchParams.get("attribute") !== "p") {
				return undefined;
			}
			reads.series += 1;
			return HttpResponse.json({
				version_id: "v-10",
				timesteps: [],
				series: {},
			});
		}),
	);
	return reads;
}

test("an output opens in the set view with every generator's output from the results, names the run, and offers no editing control", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();

	// Act
	await renderOutput();

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
	expect(await cell(2, "ES1-ccgt")).toHaveTextContent("3");
	expect(await cell(0, "ES1-wind")).toHaveTextContent("");
	expect(screen.getByText("Read-only")).toBeInTheDocument();
	expect(await screen.findByText(/^Output of run/)).toHaveTextContent(
		"Output of run 3f2a91c4, version 10",
	);
	expect(screen.getByText(/2 hold a series$/)).toBeInTheDocument();
	expect(screen.getByRole("button", { name: /^Download CSV/ })).toBeEnabled();
	for (const name of [
		"Fill down",
		"Set selected cells",
		"Undo",
		"Import a sheet",
		/^Add series for p of/,
	]) {
		expect(screen.queryByRole("button", { name })).toBeNull();
	}
	expect(new Set(reads.results)).toEqual(new Set(["v-10"]));
	expect(new Set(reads.components)).toEqual(new Set(["v-10"]));
	expect(reads.series).toBe(0);
	await userEvent.dblClick(await cell(1, "ES1-solar"));
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
	await userEvent.keyboard("7");
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
});

test("a paste into an output does nothing, and leaves no series draft behind", async () => {
	// Arrange
	arrangeSolvedVersion();
	const { unmount } = await renderOutput();

	// Act
	await userEvent.click(await cell(0, "ES1-solar"));
	await userEvent.paste("99\n98");

	// Assert
	expect(await cell(0, "ES1-solar")).toHaveTextContent("10");
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
	expect(screen.queryByText(/edited/)).toBeNull();
	expect(screen.queryByRole("region", { name: "Series draft" })).toBeNull();
	unmount();
	forgetLoadedSeriesDrafts();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderWithRouter({
		initialLocation: `${SET}?attribute=p_max_pu`,
	});
	await cell(0, "ES1-solar");
	expect(screen.queryByRole("region", { name: "Series draft" })).toBeNull();
});

test("Without a series narrows an output to the generators its results leave out", async () => {
	// Arrange
	arrangeSolvedVersion();

	// Act
	await renderOutput(`${OUTPUT}&series=without`);

	// Assert
	expect(await cell(0, "ES1-wind")).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.cell("0", "ES1-solar")),
	).not.toBeInTheDocument();
	expect(screen.getByText("1 of 3 generators matches")).toBeInTheDocument();
});

test("Download CSV on an output writes the matched generators' output, read from the results", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();
	await renderOutput();
	await cell(0, "ES1-solar");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Download CSV of the 3 matched" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("generators-p.csv");
	expect(await downloads[0]?.text).toBe(
		[
			"timestep,ES1-solar [MW],ES1-ccgt [MW]",
			"2030-01-01T00:00,10,1",
			"2030-01-01T01:00,20,2",
			"2030-01-01T02:00,30,3",
		].join("\r\n"),
	);
	expect(new Set(reads.results)).toEqual(new Set(["v-10"]));
	expect(reads.series).toBe(0);
});

test("the old series grid URL of an output lands on the set view with the attribute and version kept", async () => {
	// Arrange
	arrangeSolvedVersion();

	// Act
	const { router } = await renderOutput(`${SET}/p?version=v-10`);

	// Assert
	expect(decodeURI(router.state.location.pathname)).toBe(
		"/projects/Iberia 2035/networks/iberia-base/components/generators/series",
	);
	expect(router.state.matches.at(-1)?.search).toEqual({
		attribute: "p",
		version: "v-10",
	});
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
});

test("a read-only grid does not raise the draft's bad cells, whichever read-only case it is", async () => {
	// Arrange
	arrangeSolvedVersion();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-11",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "abc" } } } },
	});

	// Act
	await renderOutput();
	await cell(0, "ES1-solar");

	// Assert
	expect(screen.queryByRole("alert")).toBeNull();
	expect(screen.queryByText(/are not numbers|is not a number/)).toBeNull();
});

test("an older version of an input series is read-only, pinned to that version", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw new Error("an input is not read from the results");
		}),
	);
	const series = serveTypeSeries(
		{ "ES1-solar": [0.1, 0.2, 0.3] },
		LABELS,
		"v-10",
	);

	// Act
	await renderWithRouter({
		initialLocation: `${SET}?attribute=p_max_pu&version=v-10`,
	});
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(screen.getByText("Read-only")).toBeInTheDocument();
	for (const name of [
		"Fill down",
		"Set selected cells",
		"Undo",
		"Import a sheet",
	]) {
		expect(screen.queryByRole("button", { name })).toBeNull();
	}
	expect(screen.queryByRole("region", { name: "Series draft" })).toBeNull();
	expect(new Set(reads.components)).toEqual(new Set(["v-10"]));
	expect(new Set(series.map((read) => read.version))).toEqual(
		new Set(["v-10"]),
	);
	await userEvent.dblClick(await cell(1, "ES1-solar"));
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
});
