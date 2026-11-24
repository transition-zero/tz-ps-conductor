import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import type { NetworkVersionComparison } from "@tz-ps-conductor/sdk/generated/model/networkVersionComparison";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
	run,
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
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const V2 = version(2, "Solar profiles refreshed", {
	version_id: "a1c9e0f2-v2",
	created_at: "2026-10-05T09:00:00Z",
});
const V4 = version(4, "results of run 3f2a91c4", {
	version_id: "5b77c013-v4",
	parent_version_id: "a1c9e0f2-v2",
	created_at: "2026-10-07T18:06:00Z",
});

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("p_nom", { unit: "MW" }),
			field("marginal_cost", { unit: "currency/MWh" }),
		],
	}),
	links: componentTypeDescription("Link", "links"),
	loads: componentTypeDescription("Load", "loads"),
};

const NOTHING: NetworkVersionComparison = {
	from: V2,
	to: V4,
	timesteps: {
		changed: false,
		from: { count: 8760, first: "2035-01-01 00:00", last: "2035-12-31 23:00" },
		to: { count: 8760, first: "2035-01-01 00:00", last: "2035-12-31 23:00" },
	},
	description: { changed: false, from: "", to: "" },
	components: {},
	series: { added: [], removed: [], changed: [] },
	constraints: { added: [], removed: [], changed: [] },
	derived_values: { added: [], removed: [], changed: [] },
	snapshot_weightings: { changed: false, weightings: [] },
	summary: { added: 0, removed: 0, changed: 0 },
};

const COMPARISON: NetworkVersionComparison = {
	...NOTHING,
	timesteps: {
		changed: true,
		from: { count: 8760, first: "2035-01-01 00:00", last: "2035-12-31 23:00" },
		to: {
			count: 17520,
			first: "2035-01-01 00:00",
			last: "2035-12-31 23:30",
		},
	},
	components: {
		generators: {
			added: [
				{
					name: "ES1-battery-gen",
					body: {
						bus: "ES1",
						carrier: "battery",
						p_nom: 500,
						p_nom_extendable: true,
					},
				},
			],
			removed: [{ name: "ES1-coal", body: { bus: "ES1" } }],
			changed: [
				{
					name: "ES1-ccgt",
					fields: [
						{ field: "p_nom", from: 3300, to: 3600 },
						{ field: "marginal_cost", from: null, to: 61 },
					],
				},
			],
		},
		links: {
			added: [
				{
					name: "ES3-FR1-dc",
					body: { bus0: "ES3", efficiency: { "0.0": 0.9, "1.0": 0.95 } },
				},
			],
			removed: [],
			changed: [],
		},
	},
	series: {
		added: [
			{
				type: "generators",
				component: "ES1-battery-gen",
				attribute: "p_max_pu",
				length: 8760,
			},
		],
		removed: [],
		changed: [
			{
				type: "loads",
				component: "ES1",
				attribute: "p_set",
				from_length: 8760,
				to_length: 17520,
			},
		],
	},
	summary: { added: 2, removed: 1, changed: 1 },
};

const COMPARE_PAGE =
	"/projects/Iberia%202035/networks/iberia-base/versions/compare";
const GRID = "/projects/Iberia%202035/networks/iberia-base/components";

function swapped(comparison: NetworkVersionComparison) {
	return { ...comparison, from: comparison.to, to: comparison.from };
}

function serve(
	answer: (from: string, to: string) => Response | NetworkVersionComparison,
	versions: NetworkVersion[] = [V4, V2],
) {
	const asked: { from: string | null; to: string | null }[] = [];
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: V4.version_id }),
		),
		getListNetworkVersionsMockHandler({ items: versions }),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Link", "links"),
				componentTypeSummary("Load", "loads"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(DESCRIPTIONS[String(params.type)]),
		),
		http.get(
			"*/projects/:project/networks/:name/versions\\:compare",
			({ request }) => {
				const url = new URL(request.url);
				const from = url.searchParams.get("from");
				const to = url.searchParams.get("to");
				asked.push({ from, to });
				const answered = answer(from ?? "", to ?? "");
				return answered instanceof Response
					? answered
					: HttpResponse.json(answered);
			},
		),
	);
	return asked;
}

function compareAt(from: string, to: string) {
	return `${COMPARE_PAGE}?from=${encodeURIComponent(JSON.stringify(from))}&to=${encodeURIComponent(JSON.stringify(to))}`;
}

function section(name: string) {
	return screen.getByRole("region", { name });
}

function rowOf(region: HTMLElement, name: string) {
	const row = within(region)
		.getAllByRole("listitem")
		.find((item) => within(item).queryByText(name) !== null);
	if (row === undefined) {
		throw new Error(`no row for ${name}`);
	}
	return row;
}

test("the comparison shows the summary, then each type's added, removed and changed components", async () => {
	// Arrange
	serve(() => COMPARISON);

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	const summary = await screen.findByRole("list", { name: "Summary" });
	expect(
		within(summary)
			.getAllByRole("listitem")
			.map((chip) => chip.textContent),
	).toEqual([
		"+2 added",
		"−1 removed",
		"~1 changed",
		"Time axis changed",
		"Series: 1 added · 0 removed · 1 changed",
	]);
	const generators = section("Generator");
	expect(
		within(generators).getByRole("heading", { level: 2 }),
	).toHaveTextContent("Generator · 1 added · 1 removed · 1 changed");
	expect(rowOf(generators, "ES1-battery-gen")).toHaveTextContent(
		"addedES1-battery-genbus ES1 · carrier battery · p_nom 500 MW · p_nom_extendable true",
	);
	expect(rowOf(generators, "ES1-coal")).toHaveTextContent("removedES1-coal");
	const ccgt = rowOf(generators, "ES1-ccgt");
	expect(within(ccgt).getByText("changed")).toBeVisible();
	expect(
		within(ccgt)
			.getAllByRole("row")
			.map((row) => row.textContent),
	).toEqual([
		"p_nom3,300 → 3,600 MW",
		"marginal_costdefault → 61 currency/MWh",
	]);
	expect(within(ccgt).getByRole("link", { name: "ES1-ccgt" })).toHaveAttribute(
		"href",
		`${GRID}/generators`,
	);
	expect(
		within(rowOf(generators, "ES1-battery-gen")).getByRole("link", {
			name: "ES1-battery-gen",
		}),
	).toHaveAttribute("href", `${GRID}/generators`);
	const coal = rowOf(generators, "ES1-coal");
	expect(within(coal).getByText("ES1-coal")).toBeVisible();
	expect(within(coal).queryByRole("link")).toBeNull();
	const links = section("Link");
	expect(rowOf(links, "ES3-FR1-dc")).toHaveTextContent(
		"bus0 ES3 · efficiency curve · 2 points",
	);
	expect(
		within(links).getByRole("link", { name: "ES3-FR1-dc" }),
	).toHaveAttribute("href", `${GRID}/links`);
});

test("the comparison shows the time axis and the input series by identity and length", async () => {
	// Arrange
	serve(() => COMPARISON);

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	const timeAxis = await screen.findByRole("region", { name: "Time axis" });
	expect(
		within(timeAxis)
			.getAllByRole("row")
			.map((row) => row.textContent),
	).toEqual([
		"timesteps8,760 → 17,520",
		"last2035-12-31 23:00 → 2035-12-31 23:30",
	]);
	const series = section("Input series");
	expect(within(series).getByRole("heading", { level: 2 })).toHaveTextContent(
		"Input series · 1 added · 1 changed",
	);
	expect(rowOf(series, "Generator ES1-battery-gen p_max_pu")).toHaveTextContent(
		"addedGenerator ES1-battery-gen p_max_pu8,760 values",
	);
	expect(rowOf(series, "Load ES1 p_set")).toHaveTextContent(
		"changedLoad ES1 p_set8,760 → 17,520 values",
	);
});

test("the header names both versions, marks the current one and offers to restore the older", async () => {
	// Arrange
	serve(() => COMPARISON);

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	const from = await screen.findByRole("article", { name: "From" });
	expect(from).toHaveTextContent("From v2 Solar profiles refreshed");
	expect(from).toHaveTextContent("a1c9e0f2");
	expect(within(from).queryByText("current")).toBeNull();
	const to = screen.getByRole("article", { name: "To" });
	expect(to).toHaveTextContent("To v4 results of run 3f2a91c4");
	expect(within(to).getByText("current")).toBeVisible();
	expect(screen.getByRole("button", { name: "Restore v2…" })).toBeVisible();
});

test("the header shows both versions' summaries side by side, so a changed axis or count shows", async () => {
	// Arrange
	serve(() => COMPARISON);
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) => {
			const asking = new URL(request.url).searchParams.get("version");
			return HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: asking ?? V4.version_id,
					...(asking === V2.version_id
						? {
								timesteps: ["2035-01-01T00:00", "2035-01-01T01:00"],
								component_counts: { generators: 3, loads: 1 },
							}
						: {
								timesteps: ["2035-01-01T00:00", "2035-01-02T00:00"],
								component_counts: { generators: 4, links: 1, loads: 1 },
							}),
				}),
			);
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	const from = await screen.findByRole("article", { name: "From" });
	expect(
		await within(from).findByText(
			"2 timesteps, 2035-01-01T00:00 to 2035-01-01T01:00, hourly",
		),
	).toBeVisible();
	expect(await within(from).findByText("3 generators, 1 load")).toBeVisible();
	const to = screen.getByRole("article", { name: "To" });
	expect(
		await within(to).findByText(
			"2 timesteps, 2035-01-01T00:00 to 2035-01-02T00:00, daily",
		),
	).toBeVisible();
	expect(
		await within(to).findByText("4 generators, 1 link, 1 load"),
	).toBeVisible();
});

test("a version a run wrote shows its outcome in the header", async () => {
	// Arrange
	const ran = { ...V4, authoring_run_id: "3f2a91c4-run" };
	serve(() => ({ ...COMPARISON, to: ran }), [ran, V2]);
	server.use(
		getGetRunMockHandler(
			run("3f2a91c4-run", { status: "succeeded", objective: 42 }),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	const to = await screen.findByRole("article", { name: "To" });
	expect(await within(to).findByText("Succeeded · objective 42")).toBeVisible();
	expect(
		within(screen.getByRole("article", { name: "From" })).queryByText(
			"Outcome",
		),
	).toBeNull();
});

test("a version that cannot be read says so in its header", async () => {
	// Arrange
	serve(() => COMPARISON);
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) =>
			new URL(request.url).searchParams.get("version") === V2.version_id
				? HttpResponse.json({}, { status: 500 })
				: HttpResponse.json(
						network("Iberia 2035", "iberia-base", {
							version_id: V4.version_id,
							timesteps: ["2035-01-01T00:00"],
						}),
					),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	const from = await screen.findByRole("article", { name: "From" });
	expect(
		await within(from).findByText("Could not read this version."),
	).toBeVisible();
	const to = screen.getByRole("article", { name: "To" });
	expect(await within(to).findByText(/^1 timestep/)).toBeVisible();
});

test("swap compares the other way round and offers no restore of the current version", async () => {
	// Arrange
	const asked = serve((from) =>
		from === V4.version_id ? swapped(COMPARISON) : COMPARISON,
	);
	const { router } = await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});
	await screen.findByRole("list", { name: "Summary" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Swap" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({
			from: V4.version_id,
			to: V2.version_id,
		}),
	);
	await waitFor(() =>
		expect(screen.getByRole("article", { name: "From" })).toHaveTextContent(
			"From v4",
		),
	);
	expect(asked.at(-1)).toEqual({ from: V4.version_id, to: V2.version_id });
	expect(screen.queryByRole("button", { name: /^Restore/ })).toBeNull();
});

test("two versions with the same content say so", async () => {
	// Arrange
	serve(() => NOTHING);

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	expect(
		await screen.findByText("These versions hold the same content."),
	).toBeVisible();
	for (const name of ["Generator", "Time axis", "Input series"]) {
		expect(screen.queryByRole("region", { name })).toBeNull();
	}
});

test("a type with two components added shows a row for each", async () => {
	// Arrange
	serve(() => ({
		...NOTHING,
		components: {
			generators: {
				added: [
					{ name: "gen-a", body: { bus: "ES1" } },
					{ name: "gen-b", body: { bus: "ES3" } },
				],
				removed: [],
				changed: [],
			},
		},
		summary: { added: 2, removed: 0, changed: 0 },
	}));

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	await screen.findByRole("list", { name: "Summary" });
	const generators = section("Generator");
	expect(rowOf(generators, "gen-a")).toHaveTextContent("addedgen-abus ES1");
	expect(rowOf(generators, "gen-b")).toHaveTextContent("addedgen-bbus ES3");
});

test("two versions differing only in a changed series show that series", async () => {
	// Arrange
	serve(() => ({
		...NOTHING,
		series: {
			added: [],
			removed: [],
			changed: [
				{
					type: "loads",
					component: "ES1",
					attribute: "p_set",
					from_length: 8760,
					to_length: 17520,
				},
			],
		},
	}));

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	const series = await screen.findByRole("region", { name: "Input series" });
	expect(within(series).getByRole("heading", { level: 2 })).toHaveTextContent(
		"Input series · 1 changed",
	);
	expect(rowOf(series, "Load ES1 p_set")).toHaveTextContent(
		"changedLoad ES1 p_set8,760 → 17,520 values",
	);
	expect(
		screen.queryByText("These versions hold the same content."),
	).toBeNull();
});

test("an unknown version says so and leads back to the versions", async () => {
	// Arrange
	serve(() =>
		problemResponse(404, "version-not-found", "No version v-9 in iberia-base."),
	);

	// Act
	await renderWithRouter({
		initialLocation: compareAt("v-9", V4.version_id),
	});

	// Assert
	expect(await screen.findByText("Version not found")).toBeVisible();
	expect(screen.getByText("No version v-9 in iberia-base.")).toBeVisible();
	expect(
		screen.getByRole("link", { name: "Back to Versions" }),
	).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/versions",
	);
});

test("a compare with no versions chosen asks for two, not a missing one", async () => {
	// Arrange
	serve(() => NOTHING);

	// Act
	await renderWithRouter({ initialLocation: COMPARE_PAGE });

	// Assert
	expect(await screen.findByText("Choose two versions")).toBeVisible();
	expect(screen.getByText("Choose two versions to compare.")).toBeVisible();
	expect(screen.queryByText("Version not found")).toBeNull();
});

const NANOSECONDS = "1696754321123456789";

test.each([
	["bare", NANOSECONDS],
	["quoted", JSON.stringify(NANOSECONDS)],
])(
	"a 19-digit version id typed %s into the address is compared exactly",
	async (_form, typed) => {
		// Arrange
		const digits = version(2, "Solar profiles refreshed", {
			version_id: NANOSECONDS,
		});
		const asked = serve(() => ({ ...COMPARISON, from: digits }), [V4, digits]);

		// Act
		const { router } = await renderWithRouter({
			initialLocation: `${COMPARE_PAGE}?from=${encodeURIComponent(typed)}&to=${V4.version_id}`,
		});

		// Assert
		expect(
			await screen.findByRole("article", { name: "From" }),
		).toHaveTextContent("From v2");
		expect(router.state.matches.at(-1)?.search).toEqual({
			from: NANOSECONDS,
			to: V4.version_id,
		});
		expect(asked).toEqual([{ from: NANOSECONDS, to: V4.version_id }]);
	},
);

async function openSaveAs(button: string) {
	const sent: { version_id?: string } = {};
	server.use(
		getListNetworksMockHandler(
			networkPage([network("Iberia 2035", "iberia-base")]),
		),
		getCopyNetworkMockHandler(async ({ request }) => {
			const body = (await request.json()) as {
				name: string;
				project: string;
				version_id?: string;
			};
			sent.version_id = body.version_id;
			return network(body.project, body.name);
		}),
	);
	await userEvent.click(await screen.findByRole("button", { name: button }));
	const dialog = await screen.findByRole("dialog", {
		name: "Save as new network",
	});
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 2"),
	);
	return { dialog, sent };
}

test("save as new network beside restore copies the version compared from", async () => {
	// Arrange
	serve(() => COMPARISON);
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Act
	const { dialog, sent } = await openSaveAs("Save v2 as new network…");

	// Assert
	expect(
		screen.queryByRole("button", { name: "Save v4 as new network…" }),
	).toBeNull();
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await waitFor(() => expect(sent.version_id).toBe(V2.version_id));
});

test("save as new network also copies the version compared to when it is not the current one", async () => {
	// Arrange
	serve(() => swapped(COMPARISON));
	await renderWithRouter({
		initialLocation: compareAt(V4.version_id, V2.version_id),
	});

	expect(
		await screen.findByRole("button", { name: "Save v4 as new network…" }),
	).toBeVisible();

	// Act
	const { sent, dialog } = await openSaveAs("Save v2 as new network…");

	// Assert
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await waitFor(() => expect(sent.version_id).toBe(V2.version_id));
});

test("a comparison that loads sends versions_compared once, and a swap of it sends none more", async () => {
	// Arrange
	const track = startUserpilot();
	serve((from) => (from === V4.version_id ? swapped(COMPARISON) : COMPARISON));
	const { router } = await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});
	await screen.findByRole("list", { name: "Summary" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Swap" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({
			from: V4.version_id,
			to: V2.version_id,
		}),
	);
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("versions_compared");
});

test("a comparison naming a version that is not there sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	serve(() => problemResponse(404, "version-not-found", "No such version."));

	// Act
	await renderWithRouter({
		initialLocation: compareAt(V2.version_id, V4.version_id),
	});

	// Assert
	await screen.findByText("Version not found");
	expect(track).not.toHaveBeenCalled();
});
