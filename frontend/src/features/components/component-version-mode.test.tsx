import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ComponentOutputs } from "@tz-ps-conductor/sdk/generated/model/componentOutputs";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import { tree } from "#/test/explorer";
import {
	capabilities,
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkExport,
	networkPage,
	project,
	projectPage,
	runPage,
	version,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { LABELS } from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", {
			display_name: "P Nom",
			unit: "MW",
			default: 0,
			group: "capacity",
			default_rank: 1,
		}),
		field("p_nom_opt", {
			display_name: "P Nom Opt",
			unit: "MW",
			is_output: true,
			group: "capacity",
			paired_input: "p_nom",
			default_rank: 2,
		}),
		field("p", {
			display_name: "P",
			unit: "MW",
			is_output: true,
			series_support: "optional",
		}),
	],
});

const LATEST_ROWS = [component("Generator", "ES1-ccgt", { p_nom: 4000 })];
const OLDER_ROWS = [component("Generator", "ES1-ccgt", { p_nom: 3100 })];

const LATEST_OUTPUTS: ComponentOutputs = {
	status: "succeeded",
	values: { "ES1-ccgt": { p_nom_opt: 4400 } },
	series: {},
};
const OLDER_OUTPUTS: ComponentOutputs = {
	status: "succeeded",
	values: { "ES1-ccgt": { p_nom_opt: 3300 } },
	series: { "ES1-ccgt": { p: 3 } },
};

const COLUMNS_KEY = "conductor.columns.PyPSA/generators";
const BASE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators";

function arrange(history: "kept" | "one version" = "kept") {
	const reads: { version: string | null; outputs: string | null }[] = [];
	server.use(
		getListProjectsMockHandler(projectPage([project("Iberia 2035")])),
		getGetCapabilitiesMockHandler(capabilities(history)),
		getGetNetworkMockHandler(({ request, params }) =>
			network("Iberia 2035", String(params.name), {
				version_id: new URL(request.url).searchParams.get("version") ?? "v-8",
				timesteps: LABELS,
				component_counts: { generators: 1, buses: 2 },
			}),
		),
		getListNetworksMockHandler(
			networkPage([
				network("Iberia 2035", "iberia-base", {
					version_id: "v-8",
					component_counts: { generators: 1, buses: 2 },
				}),
				network("Iberia 2035", "iberia-high", {
					version_id: "v-2",
					component_counts: { generators: 1, buses: 2 },
				}),
			]),
		),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Bus", "buses"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(({ request }) => {
			const { searchParams } = new URL(request.url);
			const asked = searchParams.get("version");
			reads.push({ version: asked, outputs: searchParams.get("outputs") });
			return asked === "v-5"
				? componentPage(OLDER_ROWS, {
						versionId: "v-5",
						outputs: OLDER_OUTPUTS,
					})
				: componentPage(LATEST_ROWS, {
						versionId: "v-8",
						outputs: LATEST_OUTPUTS,
					});
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		getListRunsMockHandler(runPage([])),
		getGetNetworkVersionMockHandler(version(5, "Solved")),
	);
	localStorage.setItem(
		COLUMNS_KEY,
		JSON.stringify(["bus", "p_nom", "p_nom_opt", "p"]),
	);
	return reads;
}

async function open(search: string) {
	const rendered = await renderWithRouter({
		initialLocation: `${BASE}${search}`,
	});
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}

const cell = (row: string, column: string) =>
	screen.findByTestId(gridTestId.cell(row, column));

afterEach(() => {
	localStorage.clear();
});

describe("the components route at a named version", () => {
	const downloads = captureDownloads();

	test("an older version opens read-only, with its own outputs and a link to the latest", async () => {
		// Arrange
		const reads = arrange();

		// Act
		await open("?version=v-5");

		// Assert
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("3,100");
		expect(await cell("ES1-ccgt", "p_nom_opt")).toHaveTextContent("3,300");
		expect(screen.getByText("Read-only")).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "Latest version" }),
		).toHaveAttribute("href", BASE);
		expect(reads).toContainEqual({ version: "v-5", outputs: "true" });
		expect(
			within(screen.getByRole("main")).queryByRole("button", { name: /^Add / }),
		).toBeNull();

		// Act
		await userEvent.dblClick(await cell("ES1-ccgt", "p_nom"));

		// Assert
		expect(screen.getAllByRole("textbox")).toHaveLength(1);
		expect(screen.queryByRole("button", { name: /^Delete / })).toBeNull();
	});

	test("an older version that holds a solve shows its outputs with the switch on, and one that holds none hides them", async () => {
		// Arrange
		arrange();
		const solved = await open("?version=v-5");
		await cell("ES1-ccgt", "p_nom_opt");

		// Assert
		expect(
			await screen.findByRole("switch", { name: "Results" }),
		).toBeChecked();
		solved.unmount();

		// Arrange
		server.use(
			getListComponentsMockHandler(
				componentPage(OLDER_ROWS, {
					versionId: "v-5",
					outputs: { status: "not_run", values: {}, series: {} },
				}),
			),
		);

		// Act
		await open("?version=v-5");

		// Assert
		await cell("ES1-ccgt", "p_nom");
		expect(
			screen.queryByTestId(gridTestId.headerCell("p_nom_opt")),
		).not.toBeInTheDocument();
		expect(
			await screen.findByRole("switch", { name: "Results" }),
		).not.toBeChecked();
	});

	test("the latest version stays editable, named or not", async () => {
		// Arrange
		arrange();

		// Act
		await open("?version=v-8");

		// Assert
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("4,000");
		expect(
			within(screen.getByRole("main")).getByRole("button", { name: /^Add / }),
		).toBeInTheDocument();
		expect(screen.queryByText("Read-only")).toBeNull();
		expect(screen.queryByRole("link", { name: "Latest version" })).toBeNull();
	});

	test("a named latest version stays editable once a save moves the latest on", async () => {
		// Arrange
		arrange();
		const { queryClient, router } = await open("?version=v-8");
		await cell("ES1-ccgt", "p_nom");
		server.use(
			getGetNetworkMockHandler(({ params }) =>
				network("Iberia 2035", String(params.name), {
					version_id: "v-9",
					timesteps: LABELS,
					component_counts: { generators: 1, buses: 2 },
				}),
			),
		);

		// Act
		await queryClient.invalidateQueries();

		// Assert
		await waitFor(() => expect(router.state.location.search).toEqual({}));
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("4,000");
		expect(
			within(screen.getByRole("main")).getByRole("button", { name: /^Add / }),
		).toBeInTheDocument();
		expect(screen.queryByText("Read-only")).toBeNull();
	});

	test("storage that keeps one version has no read-only mode", async () => {
		// Arrange
		arrange("one version");

		// Act
		await open("?version=v-5");

		// Assert
		expect(await cell("ES1-ccgt", "p_nom")).toHaveTextContent("4,000");
		expect(
			within(screen.getByRole("main")).getByRole("button", { name: /^Add / }),
		).toBeInTheDocument();
		expect(screen.queryByText("Read-only")).toBeNull();
		expect(screen.queryByRole("link", { name: "Latest version" })).toBeNull();
		expect(screen.queryByRole("status")).toBeNull();
	});

	test("the shown version is named beside the badge", async () => {
		// Arrange
		arrange();

		// Act
		await open("?version=v-5");

		// Assert
		const subtitle = (await screen.findByText("Read-only")).parentElement;
		expect(subtitle).not.toBeNull();
		expect(
			await within(subtitle as HTMLElement).findByText("Version 5"),
		).toBeInTheDocument();
	});

	test("switching type in the rail keeps the older version", async () => {
		// Arrange
		arrange();
		const { router } = await open("?version=v-5");
		await cell("ES1-ccgt", "p_nom");

		// Act
		await userEvent.click(await tree().findByRole("link", { name: /^Bus/ }));

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/projects/Iberia 2035/networks/iberia-base/components/buses",
			),
		);
		expect(router.state.location.search).toEqual({ version: "v-5" });
		expect(await screen.findByText("Read-only")).toBeInTheDocument();
	});

	test("switching type in the breadcrumbs keeps the older version", async () => {
		// Arrange
		arrange();
		const { router } = await open("?version=v-5");
		await cell("ES1-ccgt", "p_nom");

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Generator" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: /^Bus/ }));

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/projects/Iberia 2035/networks/iberia-base/components/buses",
			),
		);
		expect(router.state.location.search).toEqual({ version: "v-5" });
	});

	test("the export in a network's row menu sends the version the page shows", async () => {
		// Arrange
		arrange();
		const submitted: URL[] = [];
		server.use(
			http.post("*/projects/:project/networks/:action", ({ request }) => {
				submitted.push(new URL(request.url));
				return HttpResponse.json(networkExport("e-1"), { status: 202 });
			}),
		);
		await open("?version=v-5");
		await cell("ES1-ccgt", "p_nom");

		// Act
		await userEvent.click(
			await tree().findByRole("button", { name: "iberia-base actions" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", {
				name: "Export as PyPSA NetCDF (.nc)",
			}),
		);

		// Assert
		await waitFor(() => expect(submitted).toHaveLength(1));
		expect(submitted[0]?.searchParams.get("version")).toBe("v-5");
	});

	test("another network's type links do not carry the version being read", async () => {
		// Arrange
		arrange();
		const { router } = await open("?version=v-5");
		await cell("ES1-ccgt", "p_nom");

		// Act
		await userEvent.click(
			await tree().findByRole("button", { name: "Expand iberia-high" }),
		);
		const types = await tree().findByRole("list", {
			name: "iberia-high types",
		});
		await userEvent.click(
			await within(types).findByRole("link", { name: /^Bus/ }),
		);

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/projects/Iberia 2035/networks/iberia-high/components/buses",
			),
		);
		expect(router.state.location.search).toEqual({});
	});

	test("switching type on the latest version names no version", async () => {
		// Arrange
		arrange();
		const { router } = await open("");
		await cell("ES1-ccgt", "p_nom");

		// Act
		await userEvent.click(await tree().findByRole("link", { name: /^Bus/ }));

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/projects/Iberia 2035/networks/iberia-base/components/buses",
			),
		);
		expect(router.state.location.search).toEqual({});
	});

	test("a CSV export of an older version sends results_downloaded with the type", async () => {
		// Arrange
		const track = startUserpilot();
		arrange();
		await open("?version=v-5");
		await cell("ES1-ccgt", "p_nom");

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "CSV (selected columns)" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(track).toHaveBeenCalledWith("results_downloaded", {
			table: "generators",
		});
	});

	test("an output's series count opens its series at that version", async () => {
		// Arrange
		arrange();

		// Act
		await open("?version=v-5");

		// Assert
		expect(
			await screen.findByRole("link", { name: /1 series/ }),
		).toHaveAttribute("href", `${BASE}/series?attribute=p&version=v-5`);
	});
});

test("a network that does not exist renders the not-found state naming it", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problemResponse(404, "network-not-found", "no network 'iberia-base'"),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: BASE });

	// Assert
	expect(await screen.findByText("Network not found")).toBeInTheDocument();
});
