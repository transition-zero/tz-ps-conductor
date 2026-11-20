import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentTypeSummary,
	TypeSection,
	TypeVisibility,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { componentRowsQueryOptions } from "@/features/components/components-page";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function type(
	url_token: string,
	component_type: string,
	[slug, sectionRank]: [TypeSection, number],
	rank: number,
	visibility: TypeVisibility,
	parent: string | null = null,
): ComponentTypeSummary {
	return {
		component_type,
		url_token,
		description: `About ${component_type}.`,
		field_count: 3,
		display: {
			glyph: "generic",
			rank,
			visibility,
			section: { slug, rank: sectionRank },
			parent,
		},
	};
}

const NODES: [TypeSection, number] = ["nodes", 10];
const BRANCHES: [TypeSection, number] = ["branches", 20];
const SUPPLY: [TypeSection, number] = ["supply_and_demand", 30];
const STORAGE: [TypeSection, number] = ["storage", 40];
const GRID: [TypeSection, number] = ["network", 50];

// Listed out of order, as nothing promises the API's order.
const PYPSA = [
	type(
		"transformer_types",
		"TransformerType",
		BRANCHES,
		150,
		"on_expand",
		"transformers",
	),
	type("generators", "Generator", SUPPLY, 50, "always"),
	type("buses", "Bus", NODES, 10, "always"),
	type("lines", "Line", BRANCHES, 20, "always"),
	type("links", "Link", BRANCHES, 30, "when_present"),
	type("processes", "Process", BRANCHES, 35, "on_expand"),
	type("transformers", "Transformer", BRANCHES, 40, "when_present"),
	type("loads", "Load", SUPPLY, 60, "always"),
	type("storage_units", "StorageUnit", STORAGE, 70, "always"),
	type("stores", "Store", STORAGE, 80, "when_present"),
	type("carriers", "Carrier", GRID, 90, "always"),
	type("global_constraints", "GlobalConstraint", GRID, 100, "always"),
	type("shunt_impedances", "ShuntImpedance", NODES, 110, "on_expand"),
	type("shapes", "Shape", GRID, 130, "on_expand"),
	type("line_types", "LineType", BRANCHES, 140, "on_expand", "lines"),
];

const CALLIOPE = [
	type("nodes", "Node", NODES, 10, "always"),
	type("techs", "Tech", ["technologies", 20], 20, "always"),
	type("tech_nodes", "TechNode", ["technologies", 20], 30, "always"),
	type("globals", "Global", ["network", 30], 40, "on_expand"),
];

const G1 = {
	version_id: "v7",
	items: [{ component_type: "Generator", name: "G1" }],
	total: 1,
	limit: null,
	offset: 0,
};

const GENERIC = type("any", "Any", GRID, 1, "always").display;

const COUNTS = {
	buses: 20,
	lines: 0,
	links: 31,
	transformers: 2,
	generators: 20,
	loads: 20,
	carriers: 6,
};

function arrange({
	framework = "pypsa",
	types = PYPSA,
	counts = COUNTS,
	versionCounts = COUNTS,
}: {
	framework?: string;
	types?: ComponentTypeSummary[];
	counts?: Record<string, number>;
	versionCounts?: Record<string, number>;
} = {}) {
	const network = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework,
		version_id: "v7",
		status: "not_run",
		timesteps: [],
		component_counts: counts,
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null
				? network
				: { ...network, version_id: asked, component_counts: versionCounts };
		}),
		getGetNetworkVersionMockHandler(({ params }) => ({
			version_id: String(params.versionId),
			version_number: 3,
			title: "Edit 3",
			created_at: "2026-11-01T09:30:00Z",
			copied_from: null,
			parent_version_id: null,
			status: "not_run",
		})),
		getListNetworkVersionsMockHandler({ items: [] }),
		getListFrameworkComponentTypesMockHandler({ items: types }),
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const summary = types.find((each) => each.url_token === params.type);
			return {
				component_type: summary?.component_type ?? "Unknown",
				url_token: String(params.type),
				display: (
					summary ?? type(String(params.type), "Unknown", GRID, 1, "always")
				).display,
				fields: [],
				port_families: [],
				referenced_by: [],
			};
		}),
		getListComponentsMockHandler({
			version_id: "v7",
			items: [],
			total: 0,
			limit: null,
			offset: 0,
		}),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v7",
			weightings: {},
		}),
		getListRunsMockHandler(page([])),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
		}),
	);
}

beforeEach(() => {
	arrange();
});

function typeList() {
	return within(screen.getByRole("navigation", { name: "Component types" }));
}

function listed() {
	return typeList()
		.getAllByRole("link")
		.map((link) => link.textContent);
}

function nestedUnder(label: string) {
	const item = typeList()
		.getByRole("link", { name: new RegExp(`^${label}\\s*\\d`) })
		.closest("li");
	const [nested] = item ? within(item).queryAllByRole("list") : [];
	return nested
		? within(nested)
				.getAllByRole("link")
				.map((link) => link.textContent)
		: [];
}

test("/components lands on the first type the network holds, by section and rank", async () => {
	// Arrange
	arrange({ counts: { lines: 0, links: 4, generators: 2 } });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components`,
	});

	// Assert
	expect(router.state.location.pathname).toBe(`${NETWORK}/components/links`);
	expect(
		await screen.findByRole("heading", { level: 1, name: "Links" }),
	).toBeVisible();
});

test("/components on a network that holds nothing lands on its first listed type", async () => {
	// Arrange
	arrange({ counts: {} });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components`,
	});

	// Assert
	expect(router.state.location.pathname).toBe(`${NETWORK}/components/buses`);
});

test("an earlier version's /components lands on the first type that version holds", async () => {
	// Arrange
	arrange({ counts: { buses: 3 }, versionCounts: { generators: 5 } });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components`,
	});

	// Assert
	expect(router.state.location.pathname).toBe(
		`${NETWORK}/versions/v3/components/generators`,
	);
});

test("the type list draws the sections in order, each type with its count", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	expect(
		typeList()
			.getAllByRole("button", { expanded: true })
			.map((button) => button.textContent),
	).toEqual(["Nodes", "Branches", "Supply and demand", "Storage", "Network"]);
	expect(listed()).toEqual([
		"Buses20",
		"Lines0",
		"Links31",
		"Transformers2",
		"Generators20",
		"Loads20",
		"Storage units0",
		"Carriers6",
		"Global constraints0",
	]);
});

test("Advanced fields lists every type, a standard-type table indented after its parent", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });

	// Act
	await userEvent.click(
		typeList().getByRole("button", { name: "Advanced fields" }),
	);

	// Assert
	expect(listed()).toEqual([
		"Buses20",
		"Shunt impedances0",
		"Lines0",
		"Line types0",
		"Links31",
		"Processes0",
		"Transformers2",
		"Transformer types0",
		"Generators20",
		"Loads20",
		"Storage units0",
		"Stores0",
		"Carriers6",
		"Global constraints0",
		"Shapes0",
	]);
	expect(nestedUnder("Lines")).toEqual(["Line types0"]);
	expect(nestedUnder("Transformers")).toEqual(["Transformer types0"]);
	expect(nestedUnder("Links")).toEqual([]);
	const hide = typeList().getByRole("button", {
		name: "Hide advanced fields",
	});
	expect(hide).toHaveAttribute("aria-expanded", "true");

	// Act
	await userEvent.click(hide);

	// Assert
	expect(
		typeList().getByRole("button", { name: "Advanced fields" }),
	).toHaveAttribute("aria-expanded", "false");
	expect(typeList().queryByRole("link", { name: /^Shapes/ })).toBeNull();
});

test("a type nested two levels deep is listed under its parent, and /components lands on it when it is all the network holds", async () => {
	// Arrange
	arrange({
		types: [
			...PYPSA,
			type(
				"conductor_types",
				"ConductorType",
				BRANCHES,
				145,
				"on_expand",
				"line_types",
			),
		],
		counts: { conductor_types: 3 },
	});

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components`,
	});

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Conductor types" });
	expect(router.state.location.pathname).toBe(
		`${NETWORK}/components/conductor_types`,
	);
	expect(nestedUnder("Lines")).toEqual(["Line types0", "Conductor types3"]);
	expect(nestedUnder("Line types")).toEqual(["Conductor types3"]);
});

test("a type two levels deep opened from the URL brings every ancestor into the list", async () => {
	// Arrange
	arrange({
		types: [
			...PYPSA,
			type(
				"winding_types",
				"WindingType",
				BRANCHES,
				155,
				"on_expand",
				"transformer_types",
			),
		],
		counts: { buses: 1 },
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/winding_types`,
	});

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Winding types" });
	expect(nestedUnder("Transformers")).toEqual([
		"Transformer types0",
		"Winding types0",
	]);
});

test("a standard-type table opened from the URL is listed under its parent, though the network holds none of that parent", async () => {
	// Arrange
	arrange({ counts: { buses: 2 } });

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/transformer_types`,
	});

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Transformer types" });
	expect(listed()).toEqual([
		"Buses2",
		"Lines0",
		"Transformers0",
		"Transformer types0",
		"Generators0",
		"Loads0",
		"Storage units0",
		"Carriers0",
		"Global constraints0",
	]);
	expect(nestedUnder("Transformers")).toEqual(["Transformer types0"]);
});

test("Advanced fields is not offered when the only type behind it is the one open", async () => {
	// Arrange
	arrange({ framework: "calliope", types: CALLIOPE, counts: { nodes: 2 } });

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/globals` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Globals" });
	expect(listed()).toContain("Globals0");
	expect(
		typeList().queryByRole("button", { name: /advanced fields/i }),
	).toBeNull();
});

test("Advanced fields stays open across hiding and showing the list", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	await userEvent.click(
		typeList().getByRole("button", { name: "Advanced fields" }),
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Hide components list" }),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Show components list" }),
	);

	// Assert
	expect(listed()).toContain("Shapes0");
	expect(
		typeList().getByRole("button", { name: "Hide advanced fields" }),
	).toHaveAttribute("aria-expanded", "true");
});

test("Hide components list folds the list away until Show components list, and it stays hidden on another type", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});
	await screen.findByRole("heading", { level: 1, name: "Buses" });

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Hide components list" }),
	);

	// Assert
	expect(
		screen.queryByRole("navigation", { name: "Component types" }),
	).toBeNull();

	// Act
	await act(() => router.navigate({ href: NETWORK }));
	await act(() =>
		router.navigate({ href: `${NETWORK}/components/generators` }),
	);

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Generators" });
	expect(
		screen.queryByRole("navigation", { name: "Component types" }),
	).toBeNull();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Show components list" }),
	);

	// Assert
	expect(listed()).toContain("Generators20");
});

test("a section's header folds its types away and back", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	const branches = typeList().getByRole("button", { name: "Branches" });

	// Act
	await userEvent.click(branches);

	// Assert
	expect(branches).toHaveAttribute("aria-expanded", "false");
	expect(typeList().queryByRole("link", { name: /^Links/ })).toBeNull();

	// Act
	await userEvent.click(branches);

	// Assert
	expect(typeList().getByRole("link", { name: /^Links/ })).toBeVisible();
});

test("the shown type is the current one in the list, and another opens on a click", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});
	await screen.findByRole("heading", { level: 1, name: "Buses" });

	// Act
	await userEvent.click(typeList().getByRole("link", { name: /^Generators/ }));

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Generators" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		`${NETWORK}/components/generators`,
	);
	expect(typeList().getByRole("link", { name: /^Generators/ })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(typeList().getByRole("link", { name: /^Buses/ })).not.toHaveAttribute(
		"aria-current",
	);
});

test("a type behind Advanced fields that the URL opens is listed", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/shapes` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Shapes" });
	expect(typeList().getByRole("link", { name: /^Shapes/ })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test.each([
	...PYPSA.map(
		({ url_token }) => ["PyPSA", url_token, "pypsa", PYPSA] as const,
	),
	...CALLIOPE.map(
		({ url_token }) => ["Calliope", url_token, "calliope", CALLIOPE] as const,
	),
])(
	"a %s network's %s open with their own rows",
	async (_, token, framework, types) => {
		// Arrange
		arrange({ framework, types });
		const declared = (type: string) => {
			if (!types.some(({ url_token }) => url_token === type)) {
				throw HttpResponse.json(
					{ title: "Not Found", status: 404, detail: `No type ${type}.` },
					{ status: 404 },
				);
			}
			return type;
		};
		server.use(
			getListComponentsMockHandler(({ params }) => ({
				version_id: "v7",
				items: [
					{
						component_type: "Any",
						name: `${declared(String(params.type))} row`,
					},
				],
				total: 1,
				limit: null,
				offset: 0,
			})),
			getGetFrameworkComponentTypeMockHandler(({ params }) => ({
				component_type: "Any",
				url_token: declared(String(params.type)),
				display: GENERIC,
				fields: [],
				port_families: [],
				referenced_by: [],
			})),
		);

		// Act
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/${token}`,
		});

		// Assert
		const heading = await screen.findByRole("heading", { level: 1 });
		const table = screen.getByRole("region", {
			name: heading.textContent ?? "",
		});
		expect(await within(table).findByText(`${token} row`)).toBeVisible();
		expect(typeList().getByRole("link", { current: "page" })).toHaveTextContent(
			heading.textContent ?? "",
		);
	},
);

test("a Calliope network's list holds its own sections", async () => {
	// Arrange
	arrange({
		framework: "calliope",
		types: CALLIOPE,
		counts: { nodes: 6, techs: 9, tech_nodes: 31 },
	});

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/techs` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Techs" });
	expect(
		typeList()
			.getAllByRole("button", { expanded: true })
			.map((button) => button.textContent),
	).toEqual(["Nodes", "Technologies"]);
	expect(listed()).toEqual(["Nodes6", "Techs9", "Tech nodes31"]);
});

test("a type the framework does not have shows Page not found inside the shell", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/widgets` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
	expect(screen.getByRole("banner")).toBeInTheDocument();
});

test("while the rows load, the card names the type and its count over skeleton rows", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(async () => {
			await delay("infinite");
			throw new Error("never answered");
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	const table = await screen.findByRole("region", { name: "Generators" });
	expect(
		within(table).getByRole("heading", { level: 1, name: "Generators" }),
	).toBeVisible();
	expect(within(table).getByText("20")).toBeVisible();
	expect(table).toHaveAttribute("aria-busy", "true");
	expect(within(table).queryByRole("grid")).toBeNull();
	expect(table.querySelectorAll("[data-slot=skeleton]")).toHaveLength(30);
});

test("a read that failed says so in the card, and Try again reads it again", async () => {
	// Arrange
	let answer = 503;
	server.use(
		getListComponentsMockHandler(() => {
			if (answer === 503) {
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Unavailable",
						status: 503,
						detail: "The store did not answer.",
					},
					{ status: 503 },
				);
			}
			return G1;
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const table = await screen.findByRole("region", { name: "Generators" });
	expect(
		await within(table).findByText("The store did not answer."),
	).toBeVisible();
	expect(within(table).getByRole("alert")).toHaveTextContent(
		"Generators could not be read",
	);

	// Act
	answer = 200;
	await userEvent.click(
		within(table).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(within(table).queryByRole("alert")).toBeNull());
	expect(await within(table).findByText("G1")).toBeVisible();
});

test("a rows read that fails after it once answered keeps its rows and says nothing", async () => {
	// Arrange
	let answer = 200;
	server.use(
		getListComponentsMockHandler(() => {
			if (answer === 503) {
				throw HttpResponse.json(
					{ title: "Unavailable", status: 503, detail: "Gone." },
					{ status: 503 },
				);
			}
			return G1;
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const table = await screen.findByRole("region", { name: "Generators" });
	expect(await within(table).findByText("G1")).toBeVisible();

	// Act
	answer = 503;
	await act(async () => {
		await queryClient.refetchQueries({
			queryKey: componentRowsQueryOptions("gb", "zonal", "generators").queryKey,
		});
		// React Query tells its observers on a zero timeout.
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	// Assert
	expect(
		queryClient.getQueryState(
			componentRowsQueryOptions("gb", "zonal", "generators").queryKey,
		)?.status,
	).toBe("error");
	expect(within(table).queryByRole("alert")).toBeNull();
	expect(within(table).getByText("G1")).toBeVisible();
});

test("a failed read of the type's fields says so, and Try again reads only the fields again", async () => {
	// Arrange
	let fieldsFail = true;
	let fieldReads = 0;
	let rowReads = 0;
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			fieldReads += 1;
			if (fieldsFail) {
				throw HttpResponse.json(
					{ title: "Unavailable", status: 503, detail: "No fields today." },
					{ status: 503 },
				);
			}
			return {
				component_type: "Generator",
				url_token: String(params.type),
				display: GENERIC,
				fields: [],
				port_families: [],
				referenced_by: [],
			};
		}),
		getListComponentsMockHandler(() => {
			rowReads += 1;
			return {
				version_id: "v7",
				items: [{ component_type: "Generator", name: "G1" }],
				total: 1,
				limit: null,
				offset: 0,
			};
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const table = await screen.findByRole("region", { name: "Generators" });
	expect(await within(table).findByText("No fields today.")).toBeVisible();
	expect(within(table).getByRole("alert")).toHaveTextContent(
		"Generators could not be read",
	);
	const [fieldsBefore, rowsBefore] = [fieldReads, rowReads];

	// Act
	fieldsFail = false;
	await userEvent.click(
		within(table).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(await within(table).findByText("G1")).toBeVisible();
	expect(fieldReads).toBe(fieldsBefore + 1);
	expect(rowReads).toBe(rowsBefore);
});

test("a framework that declares no types shows Page not found for /components", async () => {
	// Arrange
	arrange({ types: [], counts: {} });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components`,
	});

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(`${NETWORK}/components`);
	expect(screen.getByRole("banner")).toBeInTheDocument();
});

test("an earlier version's page lists that version's counts", async () => {
	// Arrange
	arrange({ counts: { generators: 58 }, versionCounts: { generators: 57 } });

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Generators" });
	expect(listed()).toContain("Generators57");
	expect(typeList().getByRole("link", { name: /^Loads/ })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v3/components/loads`,
	);
});
