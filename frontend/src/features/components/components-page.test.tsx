import type { QueryClient } from "@tanstack/react-query";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { componentRowsQueryOptions } from "@/features/components/utils";
import {
	arrange,
	BRANCHES,
	CALLIOPE,
	field,
	GENERIC,
	NETWORK,
	PYPSA,
	type,
} from "@/test/components";
import { overviewReads } from "@/test/overview-reads";
import { queryObserversNotified } from "@/test/query";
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

const G1 = {
	version_id: "v7",
	items: [{ component_type: "Generator", name: "G1" }],
	total: 1,
	limit: null,
	offset: 0,
};

beforeEach(() => {
	overviewReads();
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
		"Stores0",
		"Carriers6",
		"Global constraints0",
	]);
});

test("Clear filter empties the row filter and goes away", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	expect(
		screen.queryByRole("button", { name: "Clear filter" }),
	).not.toBeInTheDocument();
	await userEvent.type(filter, "bus");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));

	// Assert
	expect(filter).toHaveValue("");
	expect(
		screen.queryByRole("button", { name: "Clear filter" }),
	).not.toBeInTheDocument();
});

test("Show advanced types lists every type, a standard-type table indented after its parent", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });

	// Act
	await userEvent.click(
		typeList().getByRole("button", { name: "Show advanced types" }),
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
		name: "Hide advanced types",
	});
	expect(hide).toHaveAttribute("aria-expanded", "true");

	// Act
	await userEvent.click(hide);

	// Assert
	expect(
		typeList().getByRole("button", { name: "Show advanced types" }),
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
		"Links0",
		"Transformers0",
		"Transformer types0",
		"Generators0",
		"Loads0",
		"Storage units0",
		"Stores0",
		"Carriers0",
		"Global constraints0",
	]);
	expect(nestedUnder("Transformers")).toEqual(["Transformer types0"]);
});

test("Show advanced types is not offered when the only type behind it is the one open", async () => {
	// Arrange
	arrange({ framework: "calliope", types: CALLIOPE, counts: { nodes: 2 } });

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/globals` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Globals" });
	expect(listed()).toContain("Globals0");
	expect(
		typeList().queryByRole("button", { name: /advanced types/i }),
	).toBeNull();
});

test("Show advanced types stays open across hiding and showing the list", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	await userEvent.click(
		typeList().getByRole("button", { name: "Show advanced types" }),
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
		typeList().getByRole("button", { name: "Hide advanced types" }),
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
	await act(async () => router.navigate({ href: NETWORK }));
	await act(async () =>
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

test("an advanced type that the URL opens is listed", async () => {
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
		await screen.findByRole("heading", { level: 1 });
		const current = typeList().getByRole("link", { current: "page" });
		const label = (current.textContent ?? "").replace(/[\d,]+$/, "");
		expect(
			screen.getByRole("heading", { level: 1, name: label }),
		).toBeVisible();
		const table = screen.getByRole("region", { name: label });
		expect(await within(table).findByText(`${token} row`)).toBeVisible();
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
		await queryObserversNotified();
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

test("when the rows' version has gone before its series are read, Try again reads the rows again too", async () => {
	// Arrange
	let rowsAt = "v7";
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: rowsAt,
			items: [{ component_type: "Generator", name: `G at ${rowsAt}` }],
			total: 1,
			limit: null,
			offset: 0,
		})),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version !== "v8") {
				throw HttpResponse.json(
					{
						type: "version-not-found",
						title: "Not found",
						status: 404,
						detail: "No such version.",
					},
					{ status: 404 },
				);
			}
			return { version_id: "v8", series: {} };
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const table = await screen.findByRole("region", { name: "Generators" });
	expect(await within(table).findByText("No such version.")).toBeVisible();

	// Act
	rowsAt = "v8";
	await userEvent.click(
		within(table).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(await within(table).findByText("G at v8")).toBeVisible();
	expect(within(table).queryByRole("alert")).toBeNull();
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

const G2 = {
	version_id: "v8",
	items: [{ component_type: "Generator", name: "G2", carrier: "gas" }],
	total: 1,
	limit: null,
	offset: 0,
};

const moveNetworkTo = (queryClient: QueryClient, version: string) =>
	act(async () => {
		queryClient.setQueryData<Network>(
			getGetNetworkQueryKey("gb", "zonal"),
			(was) => was && { ...was, version_id: version },
		);
	});

async function openGeneratorsAtV7() {
	arrange({
		fields: {
			generators: [field("carrier", { value_type: "string", rank: 1 })],
		},
	});
	server.use(
		getListComponentsMockHandler({
			...G1,
			items: [{ component_type: "Generator", name: "G1", carrier: "gas" }],
		}),
	);
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
	return rendered;
}

test("the network moving past the rows reads the rows again, and editing resumes on them", async () => {
	// Arrange
	const { queryClient } = await openGeneratorsAtV7();
	server.use(getListComponentsMockHandler(G2));

	// Act
	await moveNetworkTo(queryClient, "v8");

	// Assert
	await screen.findByTestId(gridTestId.cell("G2", "name"));
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("G2", "carrier")),
	);
	expect(
		await screen.findByRole("textbox", { name: "Carrier of G2" }),
	).toBeVisible();
});

test("the rows read again after the network moved past them failing says so, and Try again reads them", async () => {
	// Arrange
	const { queryClient } = await openGeneratorsAtV7();
	server.use(
		getListComponentsMockHandler(() => {
			throw HttpResponse.json(
				{ title: "Unavailable", status: 503, detail: "Gone." },
				{ status: 503 },
			);
		}),
	);

	// Act
	await moveNetworkTo(queryClient, "v8");

	// Assert
	const table = screen.getByRole("region", { name: "Generators" });
	expect(await within(table).findByText("Gone.")).toBeVisible();
	server.use(getListComponentsMockHandler(G2));
	await userEvent.click(
		within(table).getByRole("button", { name: "Try again" }),
	);
	expect(await within(table).findByText("G2")).toBeVisible();
}, 20000);

test("the network moving past the rows closes an open editor without an error", async () => {
	// Arrange
	const { queryClient } = await openGeneratorsAtV7();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("G1", "carrier")),
	);
	await screen.findByRole("textbox", { name: "Carrier of G1" });
	server.use(
		getListComponentsMockHandler(async () => {
			await delay("infinite");
			return G2;
		}),
	);

	// Act
	await moveNetworkTo(queryClient, "v8");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("textbox", { name: "Carrier of G1" })).toBeNull(),
	);
	expect(screen.getByTestId(gridTestId.cell("G1", "name"))).toBeVisible();
});

test("rows behind the network, read again, say Updating", async () => {
	// Arrange
	const { queryClient } = await openGeneratorsAtV7();
	server.use(
		getListComponentsMockHandler(async () => {
			await delay("infinite");
			return G2;
		}),
	);

	// Act
	await moveNetworkTo(queryClient, "v8");

	// Assert
	expect(await screen.findByText("Updating…")).toBeVisible();
});

test("Delete on a cell of rows behind the network is left to the browser", async () => {
	// Arrange
	const { queryClient } = await openGeneratorsAtV7();
	server.use(
		getListComponentsMockHandler(async () => {
			await delay("infinite");
			return G2;
		}),
	);
	await moveNetworkTo(queryClient, "v8");
	await screen.findByText("Updating…");
	const cell = screen.getByTestId(gridTestId.cell("G1", "carrier"));
	await userEvent.click(cell);

	// Act
	const left = fireEvent.keyDown(cell, { key: "Delete", code: "Delete" });

	// Assert
	expect(left).toBe(true);
});

test("rows newer than a network read that keeps failing say so, and Try again reads the network", async () => {
	// Arrange
	const { queryClient } = await openGeneratorsAtV7();
	server.use(
		getGetNetworkMockHandler(() => {
			throw HttpResponse.json(
				{ title: "Unavailable", status: 503, detail: "Network gone." },
				{ status: 503 },
			);
		}),
		getListComponentsMockHandler(G2),
	);

	// Act
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: componentRowsQueryOptions("gb", "zonal", "generators").queryKey,
		}),
	);

	// Assert
	const table = screen.getByRole("region", { name: "Generators" });
	expect(await within(table).findByText("Network gone.")).toBeVisible();
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v8",
			}),
		),
	);
	await userEvent.click(
		within(table).getByRole("button", { name: "Try again" }),
	);
	await userEvent.dblClick(
		await within(table).findByTestId(gridTestId.cell("G2", "carrier")),
	);
	expect(
		await screen.findByRole("textbox", { name: "Carrier of G2" }),
	).toBeVisible();
}, 20000);

test("rows read at a version newer than the network read the network again, and editing resumes", async () => {
	// Arrange
	const { queryClient } = await openGeneratorsAtV7();
	server.use(
		getGetNetworkMockHandler(() =>
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v8",
			}),
		),
		getListComponentsMockHandler(G2),
	);

	// Act
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: componentRowsQueryOptions("gb", "zonal", "generators").queryKey,
		}),
	);

	// Assert
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("G2", "carrier")),
	);
	expect(
		await screen.findByRole("textbox", { name: "Carrier of G2" }),
	).toBeVisible();
});
