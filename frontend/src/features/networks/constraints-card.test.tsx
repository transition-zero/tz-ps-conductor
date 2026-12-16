import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentTypeSummary,
	Constraint,
	ConstraintCheckRequest,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { overviewReads } from "@/test/overview-reads";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";

let current: Network;
let globals: ComponentBody[];
let declared: string[];
let globalFails: boolean;
let globalReads: URL[];
let defaults: Record<string, string | number | null>;
let supports: boolean;

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function custom(name: string, expression: string): Constraint {
	return { name, expression };
}

function global(name: string, extra: Record<string, unknown> = {}) {
	return {
		component_type: "GlobalConstraint",
		name,
		type: "primary_energy",
		carrier_attribute: "co2_emissions",
		sense: "<=",
		constant: 10000,
		...extra,
	} satisfies ComponentBody;
}

function problem(status: number, type: string, detail: string) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

function field(name: string, value: string | number | null) {
	const [template] = getGetFrameworkComponentTypeResponseMock().fields;
	return {
		...(template as NonNullable<typeof template>),
		name,
		default: value,
	};
}

function typeSummary(url_token: string): ComponentTypeSummary {
	return {
		component_type: url_token,
		url_token,
		field_count: 1,
		display: {
			glyph: "generic",
			rank: 0,
			visibility: "always",
			section: { slug: "other", rank: 0 },
			parent: null,
		},
	};
}

beforeEach(() => {
	overviewReads();
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		timesteps: [],
		component_counts: {},
		constraints: [],
		results_run_id: null,
	});
	globals = [];
	declared = ["buses", "global_constraints"];
	globalFails = false;
	globalReads = [];
	supports = true;
	defaults = {
		type: "primary_energy",
		carrier_attribute: "co2_emissions",
		sense: "==",
		constant: "0",
	};
	server.use(
		getGetFrameworkMockHandler(({ params }) => ({
			name: String(params.framework),
			version: null,
			revision: "r1",
			component_type_count: 0,
			supports_constraints: supports,
		})),
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: "GlobalConstraint",
			url_token: String(params.type),
			fields: Object.entries(defaults).map(([name, value]) =>
				field(name, value),
			),
			display: {
				glyph: "generic",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families: [],
			referenced_by: [],
		})),
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null ? current : { ...current, version_id: asked };
		}),
		getListComponentsMockHandler(({ request, params }) => {
			if (params.type !== "global_constraints")
				return {
					version_id: "v7",
					items: [],
					total: 0,
					limit: null,
					offset: 0,
				};
			const url = new URL(request.url);
			globalReads.push(url);
			if (globalFails)
				throw problem(503, "/problems/store-unavailable", "The store is down.");
			const limit = Number(url.searchParams.get("limit") ?? globals.length);
			return {
				version_id: "v7",
				items: globals.slice(0, limit),
				total: globals.length,
				limit,
				offset: 0,
			};
		}),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetNetworkVersionMockHandler(({ params }) => ({
			version_id: String(params.versionId),
			version_number: 3,
			title: "Edit 3",
			created_at: "2026-11-01T09:30:00Z",
			copied_from: null,
		})),
		getListFrameworkComponentTypesMockHandler(() => ({
			items: declared.map(typeSummary),
		})),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v7",
			weightings: {},
		}),
		getListRunsMockHandler(() => page([])),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler(() => ({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		})),
	);
});

async function card() {
	const title = await screen.findByRole("heading", { name: "Constraints" });
	return within(title.closest("section") as HTMLElement);
}

async function section(name: "Custom" | "Global") {
	return within(await (await card()).findByRole("list", { name }));
}

function hrefOf(element: HTMLElement) {
	return element.closest("a")?.getAttribute("href");
}

test("custom constraints show their name and no expression, before the global ones with their type and words", async () => {
	// Arrange
	current.constraints = [
		custom("Scottish export limit", "Link.p[Z1_4-Z1_2] <= 6000"),
		custom("Minimum wind share", "Generator.p >= 0.4 * Load.p"),
	];
	globals = [global("CO2 cap")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const customs = await section("Custom");
	const items = customs.getAllByRole("listitem");
	expect(items).toHaveLength(2);
	expect(
		within(items[0] as HTMLElement).getByText("Scottish export limit"),
	).toBeVisible();
	expect(
		within(items[0] as HTMLElement).getByRole("button", {
			name: "About Scottish export limit",
		}),
	).toBeVisible();
	expect(
		within(items[1] as HTMLElement).getByText("Minimum wind share"),
	).toBeVisible();
	expect(
		(await card()).queryByText(/Link\.p|Generator\.p/),
	).not.toBeInTheDocument();
	const row = within((await section("Global")).getByRole("listitem"));
	expect(row.getByText("CO2 cap")).toBeVisible();
	expect(row.getByText("primary_energy")).toBeVisible();
	expect(row.getByText("co2_emissions <= 10,000")).toBeVisible();
	const lists = (await card()).getAllByRole("list");
	expect(lists.map((list) => list.getAttribute("aria-label"))).toEqual([
		"Custom",
		"Global",
	]);
});

test("a global constraint with no carrier attribute reads a dash in its place", async () => {
	// Arrange
	defaults.carrier_attribute = null;
	globals = [
		global("Line volume", {
			carrier_attribute: null,
			sense: "==",
			constant: 2.5,
		}),
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const row = within((await section("Global")).getByRole("listitem"));
	expect(row.getByText("— == 2.5")).toBeVisible();
});

test("7 custom constraints show the first 5, then 2 more to the list", async () => {
	// Arrange
	current.constraints = Array.from({ length: 7 }, (_, index) =>
		custom(`Limit ${index + 1}`, `x${index + 1} <= 1`),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const customs = await section("Custom");
	const items = customs.getAllByRole("listitem");
	expect(items).toHaveLength(6);
	expect(customs.getByText("Limit 5")).toBeVisible();
	expect(customs.queryByText("Limit 6")).not.toBeInTheDocument();
	const more = customs.getByRole("link", { name: "2 more" });
	expect(items[5]).toContainElement(more);
	expect(hrefOf(more)).toBe(`${NETWORK}/components/custom_constraints`);
});

test("the ⓘ beside a custom constraint shows its expression on a click", async () => {
	// Arrange
	current.constraints = [
		custom("Scottish export limit", "Link.p[Z1_4-Z1_2] <= 6000"),
	];
	await renderWithRouter({ initialLocation: NETWORK });
	const customs = await section("Custom");

	// Act
	await userEvent.click(
		customs.getByRole("button", { name: "About Scottish export limit" }),
	);

	// Assert
	const help = await screen.findByRole("dialog", {
		name: "Scottish export limit",
	});
	expect(within(help).getByText("Link.p[Z1_4-Z1_2] <= 6000")).toBeVisible();
});

test("the ⓘ opens from the keyboard", async () => {
	// Arrange
	current.constraints = [custom("Limit", "x <= 1")];
	await renderWithRouter({ initialLocation: NETWORK });
	const customs = await section("Custom");
	customs.getByRole("link", { name: "Limit" }).focus();

	// Act
	await userEvent.tab();
	expect(customs.getByRole("button", { name: "About Limit" })).toHaveFocus();
	await userEvent.keyboard("{Enter}");

	// Assert
	const help = await screen.findByRole("dialog", { name: "Limit" });
	expect(within(help).getByText("x <= 1")).toBeVisible();
});

test("an expression shows as written, its backticks and tildes kept", async () => {
	// Arrange
	current.constraints = [
		custom("Odd carrier", 'Generator[carrier="`a`~b~"].p_nom <= 1'),
	];
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		(await section("Custom")).getByRole("button", {
			name: "About Odd carrier",
		}),
	);

	// Assert
	const help = await screen.findByRole("dialog", { name: "Odd carrier" });
	expect(
		within(help).getByText('Generator[carrier="`a`~b~"].p_nom <= 1'),
	).toBeVisible();
});

test("an expression keeps its spaces and line breaks in the ⓘ", async () => {
	// Arrange
	const expression = 'Generator[carrier="offshore  wind"].p_nom\n  <= 1';
	current.constraints = [custom("Spaced", expression)];
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		(await section("Custom")).getByRole("button", { name: "About Spaced" }),
	);

	// Assert
	const help = await screen.findByRole("dialog", { name: "Spaced" });
	const shown = within(help).getByText(expression, {
		normalizer: (text) => text,
	});
	expect(shown).toHaveClass("whitespace-pre-wrap");
});

test("a modified click on a row sets no focus target for the list", async () => {
	// Arrange
	useSaveVersion.setState({ focus: null });
	current.constraints = [
		custom("Limit 1", "x <= 1"),
		custom("Limit 2", "y <= 1"),
	];
	await renderWithRouter({ initialLocation: NETWORK });
	const customs = await section("Custom");
	const user = userEvent.setup();

	// Act
	await user.keyboard("{Control>}");
	await user.click(customs.getByRole("link", { name: "Limit 2" }));
	await user.keyboard("{/Control}");

	// Assert
	expect(useSaveVersion.getState().focus).toBeNull();
});

test("while the framework is read, saved custom constraints show as loading, with no links", async () => {
	// Arrange
	server.use(getGetFrameworkMockHandler(() => new Promise(() => {})));
	current.constraints = [custom("Limit", "x <= 1")];
	globals = [global("CO2 cap")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByRole("list", { name: "Global" })).toBeVisible();
	expect(
		body.getByRole("status", { name: "Loading custom constraints" }),
	).toBeInTheDocument();
	expect(body.queryByRole("link", { name: "Limit" })).toBeNull();
});

test("while the framework is read, with no custom constraints, the global rows still show", async () => {
	// Arrange
	server.use(getGetFrameworkMockHandler(() => new Promise(() => {})));
	globals = [global("CO2 cap")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(
		within(await body.findByRole("list", { name: "Global" })).getByText(
			"CO2 cap",
		),
	).toBeVisible();
	expect(
		body.getByRole("status", { name: "Loading custom constraints" }),
	).toBeInTheDocument();
});

test("a framework that takes no custom constraints shows no Custom part, even for a network that holds some", async () => {
	// Arrange
	supports = false;
	current.constraints = [custom("Limit", "x <= 1")];
	globals = [global("CO2 cap")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByRole("list", { name: "Global" })).toBeVisible();
	expect(body.queryByRole("heading", { name: "Custom" })).toBeNull();
	expect(body.queryByText("Limit")).toBeNull();
});

test("a custom constraint's row opens Components › Custom constraints focused at it", async () => {
	// Arrange
	current.constraints = [
		custom("Scottish export limit", "Link.p[Z1_4-Z1_2] <= 6000"),
		custom("Minimum wind share", "Generator.p >= 0.4 * Load.p"),
	];
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	const row = (await section("Custom")).getByRole("link", {
		name: "Minimum wind share",
	});
	expect(hrefOf(row)).toBe(`${NETWORK}/components/custom_constraints`);

	// Act
	await userEvent.click(row);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			`${NETWORK}/components/custom_constraints`,
		),
	);
	const name = await screen.findByTestId(
		gridTestId.cell("Minimum wind share", "name"),
	);
	await waitFor(() => expect(name).toHaveFocus());
});

test("at an earlier version, a custom constraint's row opens that version's list focused at it", async () => {
	// Arrange
	current.constraints = [
		custom("Scottish export limit", "Link.p[Z1_4-Z1_2] <= 6000"),
		custom("Minimum wind share", "Generator.p >= 0.4 * Load.p"),
	];
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3`,
	});
	const row = (await section("Custom")).getByRole("link", {
		name: "Minimum wind share",
	});
	const list = `${NETWORK}/versions/v3/components/custom_constraints`;
	expect(hrefOf(row)).toBe(list);

	// Act
	await userEvent.click(row);

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe(list));
	const name = await screen.findByTestId(
		gridTestId.cell("Minimum wind share", "name"),
	);
	await waitFor(() => expect(name).toHaveFocus());
});

test("a framework that takes no custom constraints shows no Custom part", async () => {
	// Arrange
	supports = false;
	globals = [global("CO2 cap")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByRole("list", { name: "Global" })).toBeVisible();
	expect(body.queryByRole("heading", { name: "Custom" })).toBeNull();
	expect(body.queryByText("No custom constraints.")).toBeNull();
});

test("a framework that takes no custom constraints and has no global ones reads No constraints.", async () => {
	// Arrange
	supports = false;

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByText("No constraints.")).toBeVisible();
	expect(body.queryByRole("heading", { name: "Custom" })).toBeNull();
});

test("when the framework fails to load and there are no custom constraints, the Custom part shows the failure and Try again", async () => {
	// Arrange
	let fails = true;
	globals = [global("CO2 cap")];
	server.use(
		getGetFrameworkMockHandler(({ params }) => {
			if (fails)
				throw problem(503, "/problems/unavailable", "The registry is down.");
			return {
				name: String(params.framework),
				version: null,
				revision: "r1",
				component_type_count: 0,
				supports_constraints: true,
			};
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const body = await card();

	// Assert
	expect(await body.findByText("The registry is down.")).toBeVisible();
	expect(body.getByRole("heading", { name: "Custom" })).toBeVisible();
	expect(await body.findByRole("list", { name: "Global" })).toBeVisible();
	expect(body.queryByText("No constraints.")).toBeNull();

	// Act
	fails = false;
	await userEvent.click(body.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() =>
		expect(body.queryByRole("heading", { name: "Custom" })).toBeNull(),
	);
	expect(body.getByRole("list", { name: "Global" })).toBeVisible();
	expect(body.queryByText("No custom constraints.")).toBeNull();
});

test("7 global constraints read 5, show them, then All 7 to the table", async () => {
	// Arrange
	globals = Array.from({ length: 7 }, (_, index) => global(`Cap ${index + 1}`));

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const all = await (await card()).findByRole("link", { name: "All 7" });
	expect(hrefOf(all)).toBe(`${NETWORK}/components/global_constraints`);
	const globalList = await section("Global");
	const items = globalList.getAllByRole("listitem");
	expect(items).toHaveLength(6);
	expect(within(items[4] as HTMLElement).getByText("Cap 5")).toBeVisible();
	expect(items[5]).toContainElement(all);
	expect(globalList.queryByText("Cap 6")).not.toBeInTheDocument();
	expect(
		globalReads.every((url) => url.searchParams.get("limit") === "5"),
	).toBe(true);
});

test("5 global constraints show no All link", async () => {
	// Arrange
	globals = Array.from({ length: 5 }, (_, index) => global(`Cap ${index + 1}`));

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await (await section("Global")).findAllByRole("listitem"),
	).toHaveLength(5);
	expect(
		(await card()).queryByRole("link", { name: /^All/ }),
	).not.toBeInTheDocument();
});

test("each global row goes to the global constraints table, and Open table to the custom one", async () => {
	// Arrange
	globals = [global("CO2 cap")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const row = (await section("Global")).getByRole("link");
	expect(hrefOf(row)).toBe(`${NETWORK}/components/global_constraints`);
	const open = (await card()).getByRole("link", { name: "Open table" });
	expect(hrefOf(open)).toBe(`${NETWORK}/components/custom_constraints`);
});

test("Open table goes to the global constraints table where the framework takes no custom ones", async () => {
	// Arrange
	globals = [global("CO2 cap")];
	supports = false;

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const open = await (await card()).findByRole("link", { name: "Open table" });
	expect(hrefOf(open)).toBe(`${NETWORK}/components/global_constraints`);
});

test("with neither kind the card reads No constraints.", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByText("No constraints.")).toBeVisible();
	expect(body.queryByText("No custom constraints.")).not.toBeInTheDocument();
	expect(body.queryByText("No global constraints.")).not.toBeInTheDocument();
	expect(body.queryByRole("list")).not.toBeInTheDocument();
});

test("with only global constraints the card shows no Custom section", async () => {
	// Arrange
	globals = [global("CO2 cap")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await section("Global");
	const body = await card();
	expect(body.queryByRole("heading", { name: "Custom" })).toBeNull();
	expect(body.queryByText("No custom constraints.")).toBeNull();
	expect(body.queryByText("No constraints.")).not.toBeInTheDocument();
});

test("with only custom constraints the card shows no Global section", async () => {
	// Arrange
	current.constraints = [custom("Limit", "x <= 1")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByText("Limit")).toBeVisible();
	await waitFor(() =>
		expect(body.queryByRole("status", { name: /Loading/ })).toBeNull(),
	);
	expect(body.queryByRole("heading", { name: "Global" })).toBeNull();
	expect(body.queryByText("No global constraints.")).toBeNull();
	expect(body.queryByText("No constraints.")).not.toBeInTheDocument();
});

test("a failed global read shows its detail and Try again, and the custom section still shows", async () => {
	// Arrange
	current.constraints = [custom("Limit", "x <= 1")];
	globalFails = true;

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByText("The store is down.")).toBeVisible();
	expect(body.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(
		within(body.getByRole("list", { name: "Custom" })).getByText("Limit"),
	).toBeVisible();
	expect(body.queryByText("No constraints.")).not.toBeInTheDocument();
});

test("Try again reads the global constraints again", async () => {
	// Arrange
	globalFails = true;
	await renderWithRouter({ initialLocation: NETWORK });
	const body = await card();
	await body.findByText("The store is down.");
	globals = [global("CO2 cap")];
	globalFails = false;

	// Act
	await userEvent.click(body.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await (await section("Global")).findByText("CO2 cap")).toBeVisible();
});

test("a framework that does not declare global constraints is never asked for them, has no Global section, and opens the custom table", async () => {
	// Arrange
	declared = ["nodes", "techs"];
	current.framework = "calliope";
	current.constraints = [custom("Limit", "x <= 1")];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByRole("list", { name: "Custom" })).toBeVisible();
	await waitFor(() =>
		expect(
			body.queryByRole("status", { name: "Loading global constraints" }),
		).not.toBeInTheDocument(),
	);
	expect(body.queryByRole("list", { name: "Global" })).not.toBeInTheDocument();
	expect(body.queryByText("No global constraints.")).not.toBeInTheDocument();
	expect(hrefOf(body.getByRole("link", { name: "Open table" }))).toBe(
		`${NETWORK}/components/custom_constraints`,
	);
	expect(globalReads).toHaveLength(0);
});

test("a framework without global constraints and no custom ones reads No constraints.", async () => {
	// Arrange
	declared = ["nodes", "techs"];
	current.framework = "calliope";

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await (await card()).findByText("No constraints.")).toBeVisible();
	expect(globalReads).toHaveLength(0);
});

test("an earlier version reads its own global constraints, and its links keep the version", async () => {
	// Arrange
	globals = Array.from({ length: 6 }, (_, index) => global(`Cap ${index + 1}`));

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v3` });

	// Assert
	const body = await card();
	const all = await body.findByRole("link", { name: "All 6" });
	const table = `${NETWORK}/versions/v3/components/global_constraints`;
	expect(hrefOf(all)).toBe(table);
	expect(hrefOf(body.getByRole("link", { name: "Open table" }))).toBe(
		`${NETWORK}/versions/v3/components/custom_constraints`,
	);
	expect(
		hrefOf((await section("Global")).getAllByRole("link")[0] as HTMLElement),
	).toBe(table);
	expect(globalReads.length).toBeGreaterThan(0);
	expect(
		globalReads.every((url) => url.searchParams.get("version") === "v3"),
	).toBe(true);
});

test("the Constraints card sits between the Network card and Version history", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await screen.findByRole("heading", { name: "Constraints" });
	await screen.findByRole("heading", { name: "Version history" });
	const titles = (await screen.findAllByRole("heading", { level: 2 })).map(
		(heading) => heading.textContent,
	);
	const order = ["Network", "Constraints", "Version history"].map((title) =>
		titles.indexOf(title),
	);
	expect(order.every((index) => index >= 0)).toBe(true);
	expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("when the framework's types fail to load, the card shows its custom constraints, and the failure and Try again under Global", async () => {
	// Arrange
	current.constraints = [custom("Limit", "x <= 1")];
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw problem(503, "/problems/unavailable", "The registry is down.");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByRole("list", { name: "Custom" })).toBeVisible();
	expect(await body.findByText("The registry is down.")).toBeVisible();
	expect(body.getByRole("heading", { name: "Global" })).toBeVisible();
	expect(body.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(body.queryByRole("list", { name: "Global" })).not.toBeInTheDocument();
	expect(globalReads).toHaveLength(0);
});

test("when the framework's types fail to load and there are no custom constraints, the card shows the failure, not No constraints.", async () => {
	// Arrange
	let typesFail = true;
	globals = [global("CO2 cap")];
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			if (typesFail)
				throw problem(503, "/problems/unavailable", "The registry is down.");
			return { items: declared.map(typeSummary) };
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const body = await card();

	// Assert
	expect(await body.findByText("The registry is down.")).toBeVisible();
	expect(body.getByRole("heading", { name: "Global" })).toBeVisible();
	expect(body.queryByText("No constraints.")).not.toBeInTheDocument();

	// Act
	typesFail = false;
	await userEvent.click(body.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await (await section("Global")).findByText("CO2 cap")).toBeVisible();
});

test("a sparse global constraint reads its type, carrier attribute and sense from the type's defaults", async () => {
	// Arrange
	globals = [
		{ component_type: "GlobalConstraint", name: "CO2 cap", constant: 5 },
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const row = within(await (await section("Global")).findByRole("listitem"));
	expect(await row.findByText("primary_energy")).toBeVisible();
	expect(row.getByText("co2_emissions == 5")).toBeVisible();
});

test("a global constraint with no sense and no default for it prints no double space", async () => {
	// Arrange
	defaults.sense = null;
	globals = [
		{
			component_type: "GlobalConstraint",
			name: "Gas budget",
			carrier_attribute: "gas",
			constant: 5,
		},
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const words = await (await section("Global")).findByText("gas 5");
	expect(words.textContent).toBe("gas 5");
});

test("a 404 on the global read draws Not found", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(() => {
			throw problem(404, "/problems/network-not-found", "No such network.");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a failed refresh over an empty global read shows the error, not No constraints.", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	const body = await card();
	await body.findByText("No constraints.");
	globalFails = true;

	// Act
	await queryClient.refetchQueries({ type: "active" });

	// Assert
	expect(await body.findByText("The store is down.")).toBeVisible();
	expect(body.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(body.queryByText("No constraints.")).not.toBeInTheDocument();
});

test("Open table waits for the framework's answer, so it never first leads to the global table", async () => {
	// Arrange
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	globals = [global("CO2 cap")];
	server.use(
		getGetFrameworkMockHandler(async ({ params }) => {
			await held;
			return {
				name: String(params.framework),
				version: null,
				revision: "r1",
				component_type_count: 0,
				supports_constraints: true,
			};
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const body = await card();
	await (await section("Global")).findByRole("link");
	expect(body.queryByRole("link", { name: "Open table" })).toBeNull();

	// Act
	release();

	// Assert
	expect(hrefOf(await body.findByRole("link", { name: "Open table" }))).toBe(
		`${NETWORK}/components/custom_constraints`,
	);
});

test("no Global heading shows while the framework's types load, nor after for a framework without them", async () => {
	// Arrange
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	declared = ["nodes", "techs"];
	current.framework = "calliope";
	current.constraints = [custom("Limit", "x <= 1")];
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await held;
			return { items: declared.map(typeSummary) };
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const body = await card();
	await body.findByRole("list", { name: "Custom" });
	expect(
		body.getByRole("status", { name: "Loading global constraints" }),
	).toBeInTheDocument();
	expect(body.queryByRole("heading", { name: "Global" })).toBeNull();

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(
			body.queryByRole("status", { name: "Loading global constraints" }),
		).not.toBeInTheDocument(),
	);
	expect(body.queryByRole("heading", { name: "Global" })).toBeNull();
});

test("a small constant keeps its significant digits", async () => {
	// Arrange
	globals = [global("Tiny cap", { constant: 0.0001 })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await (await section("Global")).findByText("co2_emissions <= 0.0001"),
	).toBeVisible();
});

test("an empty constant takes the type's default", async () => {
	// Arrange
	defaults.constant = "7";
	globals = [global("Default cap", { constant: "" })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await (await section("Global")).findByText("co2_emissions <= 7"),
	).toBeVisible();
});

test("a constant that is not a finite number shows as received", async () => {
	// Arrange
	globals = [global("Open cap", { constant: "Infinity" })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await (await section("Global")).findByText("co2_emissions <= Infinity"),
	).toBeVisible();
});

test("a 404 for an unknown component type shows in the card, with custom still showing", async () => {
	// Arrange
	current.constraints = [custom("Limit", "x <= 1")];
	server.use(
		getListComponentsMockHandler(() => {
			throw problem(
				404,
				"/problems/component-type-not-found",
				"No such component type.",
			);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(await body.findByText("No such component type.")).toBeVisible();
	expect(body.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(
		within(body.getByRole("list", { name: "Custom" })).getByText("Limit"),
	).toBeVisible();
	expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
});

test("with no custom constraints, the whole body loads as Loading constraints", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => new Promise(() => {})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await card();
	expect(
		await body.findByRole("status", { name: "Loading constraints" }),
	).toBeInTheDocument();
	expect(
		body.queryByRole("status", { name: "Loading global constraints" }),
	).toBeNull();
});
