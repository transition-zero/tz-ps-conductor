import type { QueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListNetworkVersionsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { componentRowsQueryOptions } from "@/features/components/utils";
import { arrange, field, NETWORK } from "@/test/components";
import { renderWithRouter, screen, waitFor, within } from "@/test/render";
import { server } from "@/test/server";

const FIELDS = [
	field("p_nom", { group: "capacity", unit: "MW", rank: 1 }),
	field("p_nom_opt", {
		group: "capacity",
		unit: "MW",
		rank: 1,
		pairedInput: "p_nom",
	}),
];

const ROWS = [
	{ component_type: "Generator", name: "Z1 wind", p_nom: 1200 },
] as ComponentBody[];

function version(
	version_id: string,
	version_number: number,
	status: NetworkVersion["status"],
): NetworkVersion {
	return {
		version_id,
		version_number,
		title: `Edit ${version_number}`,
		created_at: "2026-11-01T09:30:00Z",
		parent_version_id: null,
		status,
	};
}

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { "Z1 wind": { p_nom_opt: 1300 } },
	series: {},
};

function arrangeBanner({
	outputs,
	versions,
}: {
	outputs?: ComponentOutputs;
	versions: NetworkVersion[];
}) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		versionRows: { generators: ROWS },
		versions,
		...(outputs && { outputs: { generators: outputs } }),
	});
}

async function show(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(
		gridTestId.cell("Z1 wind", "name"),
		{},
		{ timeout: 5000 },
	);
	return rendered;
}

async function open(arranged: Parameters<typeof arrangeBanner>[0]) {
	arrangeBanner(arranged);
	return show();
}

// Every read has answered, so a banner that would show has shown.
async function settled(queryClient: QueryClient) {
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

beforeEach(() => {
	localStorage.clear();
});

test("a version no solve wrote names the last version with results and links to it", async () => {
	// Act
	await open({
		versions: [
			version("v4", 4, "succeeded"),
			version("v5", 5, "succeeded"),
			version("v6", 6, "failed"),
			version("v7", 7, "not_run"),
		],
	});

	// Assert
	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent(
		"Results are for v5, the last version with results. v7 has not been solved.",
	);
	expect(within(banner).getByText("v5", { selector: "strong" })).toBeVisible();
	expect(screen.getByRole("link", { name: "Open v5" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v5/components/generators`,
	);
});

test("a version that holds a solve shows no banner, whatever the list of versions says", async () => {
	// Act
	const { queryClient } = await open({
		outputs: SOLVED,
		versions: [version("v5", 5, "succeeded"), version("v7", 7, "not_run")],
	});

	await settled(queryClient);

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeChecked();
	expect(screen.queryByText(/^Results are for/)).toBeNull();
});

test("a network never solved shows no banner", async () => {
	// Act
	const { queryClient } = await open({
		versions: [version("v6", 6, "failed"), version("v7", 7, "not_run")],
	});
	await settled(queryClient);

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeVisible();
	expect(screen.queryByText(/^Results are for/)).toBeNull();
});

test("a type with no outputs shows the banner, though it has no Results switch", async () => {
	// Arrange
	arrange({
		fields: { carriers: [field("co2_emissions", { unit: "t/MWh", rank: 1 })] },
		rows: {
			carriers: [
				{ component_type: "Carrier", name: "gas", co2_emissions: 0.19 },
			] as ComponentBody[],
		},
		versions: [version("v5", 5, "succeeded"), version("v7", 7, "not_run")],
	});

	// Act
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/carriers`,
	});
	await screen.findByTestId(
		gridTestId.cell("gas", "name"),
		{},
		{ timeout: 5000 },
	);
	await settled(queryClient);

	// Assert
	expect(screen.queryByRole("switch", { name: "Results" })).toBeNull();
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Results are for v5, the last version with results. v7 has not been solved.",
	);
});

test("the banner names the version the rows were read at", async () => {
	// Arrange
	arrangeBanner({
		versions: [
			version("v5", 5, "succeeded"),
			version("v6", 6, "not_run"),
			version("v7", 7, "not_run"),
		],
	});
	server.use(
		getListComponentsMockHandler({
			version_id: "v6",
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: { status: "not_run", values: {}, series: {} },
		}),
	);

	// Act
	await show();

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"v6 has not been solved.",
	);
});

test("a server that keeps no history shows no banner", async () => {
	// Arrange
	arrangeBanner({
		versions: [version("v5", 5, "succeeded"), version("v7", 7, "not_run")],
	});
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: {
				is_available: false,
				reason: "git-not-installed",
				detail: "",
			},
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			mcp_server: { is_available: false, reason: "configured", detail: "" },
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
		}),
	);

	// Act
	const { queryClient } = await show();
	await settled(queryClient);

	// Assert
	expect(screen.queryByText(/^Results are for/)).toBeNull();
});

test("an earlier version that holds a solve shows its outputs under Results on, and no banner", async () => {
	// Arrange
	arrangeBanner({
		outputs: SOLVED,
		versions: [version("v5", 5, "succeeded"), version("v7", 7, "not_run")],
	});

	// Act
	const { queryClient } = await show(
		`${NETWORK}/versions/v5/components/generators`,
	);
	await settled(queryClient);

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeChecked();
	expect(
		screen.getByTestId(gridTestId.cell("Z1 wind", "p_nom_opt")),
	).toHaveTextContent("1,300");
	expect(screen.queryByText(/^Results are for/)).toBeNull();
});

test("a history read after newer versions landed still names the last version with results before the rows' version", async () => {
	// Arrange
	arrangeBanner({
		versions: [
			version("v5", 5, "succeeded"),
			version("v7", 7, "not_run"),
			version("v8", 8, "succeeded"),
		],
	});

	// Act
	await show();

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Results are for v5, the last version with results. v7 has not been solved.",
	);
});

test("a version whose solve found no answer says it holds no results", async () => {
	// Act
	await open({
		outputs: { status: "infeasible", values: {}, series: {} },
		versions: [version("v5", 5, "succeeded"), version("v7", 7, "infeasible")],
	});

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Results are for v5, the last version with results. v7 holds no results.",
	);
});

test("a history read before the rows' version landed is read again", async () => {
	// Arrange
	arrangeBanner({ versions: [] });
	let reads = 0;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			reads += 1;
			return {
				items:
					reads === 1
						? [version("v5", 5, "succeeded")]
						: [version("v5", 5, "succeeded"), version("v7", 7, "not_run")],
			};
		}),
	);

	// Act
	await show();

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Results are for v5, the last version with results. v7 has not been solved.",
	);
});

test("once the rows' version holds a solve, the history is not read again for it", async () => {
	// Arrange
	arrangeBanner({ versions: [] });
	let reads = 0;
	server.use(
		getListNetworkVersionsMockHandler(() => {
			reads += 1;
			return {
				items: [version("v5", 5, "succeeded"), version("v7", 7, "not_run")],
			};
		}),
	);
	const { queryClient } = await show();
	await screen.findByRole("status");
	server.use(
		getListComponentsMockHandler({
			version_id: "v8",
			items: ROWS,
			total: ROWS.length,
			limit: null,
			offset: 0,
			outputs: SOLVED,
		}),
	);

	// Act
	await queryClient.invalidateQueries({
		queryKey: componentRowsQueryOptions("gb", "zonal", "generators").queryKey,
	});

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("switch", { name: "Results" })).toBeChecked(),
	);
	await settled(queryClient);
	expect(screen.queryByText(/^Results are for/)).toBeNull();
	expect(reads).toBe(1);
});
