import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	Network,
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
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkFiguresMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

import { figureHash, server, figures as serverFigures } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";
const READ = ["carriers"];

let current: Network;
let components: Record<string, ComponentBody[]>;
let ahead: Record<string, ComponentBody[]> | null;
let defaults: Record<string, Record<string, string | number | null>>;
let failing: string | null;
let held: string | null;
let reads: URL[];
let aborted: string[];
let retired: string | null;
let latestReads: number;
let gate: Promise<void> | null;

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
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

function generator(
	name: string,
	carrier: string,
	p_nom: number | string,
): ComponentBody {
	return { component_type: "Generator", name, carrier, p_nom };
}

const FIGURE_BY_TYPE = {
	generators: "installed_generator_capacity_by_carrier",
	storage_units: "installed_storage_capacity_by_carrier",
} as const;

/** What the write stored for each grouped capacity figure, from these components. */
function buildFigures(
	held: Record<string, ComponentBody[]>,
): Record<string, string> {
	const built: Record<string, string> = {};
	for (const [type, name] of Object.entries(FIGURE_BY_TYPE)) {
		const rows = sumRows(held[type] ?? [], type);
		built[`figure:${name}`] = JSON.stringify({
			value: rows.reduce((total, row) => total + row.value, 0),
			held_cells: rows.length,
			hash: figureHash(name),
			rows,
		});
	}
	return built;
}

function sumRows(
	held: ComponentBody[],
	type: string,
): { key: string | null; value: number }[] {
	const totals = new Map<string | null, number>();
	for (const component of held) {
		const raw = component.p_nom ?? defaults[type]?.p_nom ?? 0;
		const mw = typeof raw === "number" ? raw : Number(raw);
		if (!Number.isFinite(mw)) continue;
		const carrier =
			typeof component.carrier === "string"
				? component.carrier
				: ((defaults[type]?.carrier as string | undefined) ?? "");
		const key = carrier === "" ? null : carrier;
		totals.set(key, (totals.get(key) ?? 0) + mw);
	}
	return [...totals].map(([key, value]) => ({ key, value }));
}

function carrier(
	name: string,
	extra: Record<string, unknown> = {},
): ComponentBody {
	return { component_type: "Carrier", name, ...extra };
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
	});
	components = { generators: [], storage_units: [], carriers: [] };
	ahead = null;
	defaults = {
		generators: { p_nom: 0, carrier: "" },
		storage_units: { p_nom: 0, carrier: "" },
	};
	failing = null;
	retired = null;
	latestReads = 0;
	gate = null;
	held = null;
	reads = [];
	aborted = [];
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields: Object.entries(defaults[String(params.type)] ?? {}).map(
				([name, value]) => field(name, value),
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
			if (asked === null) latestReads += 1;
			const counts = {
				generators: components.generators?.length ?? 0,
				storage_units: components.storage_units?.length ?? 0,
				...current.component_counts,
			};
			// The two grouped figures the write of this version would have stored for
			// these components (#2801), since the section reads them rather than the
			// components themselves.
			const held = ahead !== null && asked === null ? ahead : components;
			const shown = {
				...current,
				component_counts: counts,
				metadata: { ...current.metadata, ...buildFigures(held) },
			};
			return asked === null ? shown : { ...shown, version_id: asked };
		}),
		getGetFrameworkFiguresMockHandler(({ params }) =>
			String(params.framework).toLowerCase() === "pypsa"
				? serverFigures()
				: { figures: [] },
		),
		getListComponentsMockHandler(async ({ request, params }) => {
			const type = String(params.type);
			const url = new URL(request.url);
			reads.push(url);
			if (type === held) {
				request.signal.addEventListener("abort", () => aborted.push(type));
				await delay("infinite");
			}
			const pinned = url.searchParams.get("version");
			if (retired !== null && pinned === retired) {
				if (gate !== null) await gate;
				if (current.version_id === retired) current.version_id = "v8";
				throw problem(404, "/problems/version-not-found", "No such version.");
			}
			if (type === failing)
				throw problem(503, "/problems/store-unavailable", "The store is down.");
			const asked = url.searchParams.get("version");
			const items =
				(ahead !== null && asked === null ? ahead[type] : undefined) ??
				components[type] ??
				[];
			return {
				version_id: asked ?? "v7",
				items,
				total: items.length,
				limit: null,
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
			items: ["buses", "generators", "storage_units", "carriers"].map(
				(url_token) => ({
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
				}),
			),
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
			run_history: { is_available: true, reason: "configured", detail: "" },
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		})),
	);
});

async function capacity() {
	const title = await screen.findByRole("heading", {
		name: "Installed capacity",
	});
	return within(title.closest("section") as HTMLElement);
}

async function total() {
	const heading = await screen.findByRole("heading", {
		name: "Installed capacity",
	});
	return waitFor(() => {
		const shown = heading.nextElementSibling;
		expect(shown?.tagName).toBe("SPAN");
		return shown?.textContent;
	});
}

async function rows() {
	const body = await capacity();
	const list = await body.findByRole("list", {
		name: "Installed capacity by carrier",
	});
	return within(list)
		.getAllByRole("listitem")
		.map((item) => item.textContent);
}

async function settled() {
	await waitFor(() =>
		expect(
			reads.filter((url) =>
				READ.some((type) => url.pathname.endsWith(`/components/${type}`)),
			),
		).toHaveLength(READ.length),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("status", { name: "Loading installed capacity" }),
		).not.toBeInTheDocument(),
	);
}

test("the stored rows of both figures add up by carrier, with each carrier's nice name, total and share", async () => {
	// Arrange
	components.generators = [
		generator("Z1 wind", "wind", 600),
		generator("Z2 wind", "wind", 300),
		generator("Z1 gas", "gas", 1200),
	];
	components.storage_units = [
		{
			component_type: "StorageUnit",
			name: "Z1 battery",
			carrier: "battery",
			p_nom: 1000,
		},
	];
	components.carriers = [
		carrier("wind", { nice_name: "Onshore wind" }),
		carrier("gas", { nice_name: "Gas" }),
		carrier("battery"),
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("3.1 GW");
	expect(await rows()).toEqual([
		"Gas1.2 GW39%",
		"battery1 GW32%",
		"Onshore wind900 MW29%",
	]);
});

test("a network of more than 200 generators shows one total, and reads no generator", async () => {
	// Arrange. The stored figure carries one row for each carrier, however many
	// components the network holds.
	components.generators = Array.from({ length: 250 }, (_, index) =>
		generator(`g${index}`, "solar", 10),
	);
	components.carriers = [carrier("solar", { nice_name: "Solar" })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("2.5 GW");
	expect(await rows()).toEqual(["Solar2.5 GW100%"]);
	expect(
		reads.filter((url) => url.pathname.endsWith("/components/generators")),
	).toEqual([]);
});

test("a sixth carrier is shown by name rather than folded into 1 more", async () => {
	// Arrange
	components.generators = [
		generator("a", "coal", 400),
		generator("b", "gas", 300),
		{ component_type: "Generator", name: "c", carrier: "", p_nom: 100 },
		generator("d", "solar", 100),
		generator("e", "hydro", 50),
		generator("f", "oil", 50),
	];
	const errors = vi.spyOn(console, "error");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("1 GW");
	expect(await rows()).toEqual([
		"coal400 MW40%",
		"gas300 MW30%",
		"—100 MW10%",
		"solar100 MW10%",
		"hydro50 MW5%",
		"oil50 MW5%",
	]);
	expect(
		errors.mock.calls.some((call) => String(call[0]).includes("same key")),
	).toBe(false);
	errors.mockRestore();
	const body = await capacity();
	expect(body.queryByRole("button", { name: /more/ })).toBeNull();
	expect(body.getByText("—")).not.toHaveClass("text-muted-foreground");
});

test("two carriers past the fifth fold into 2 more, which expands and folds again", async () => {
	// Arrange
	components.generators = [
		generator("a", "coal", 400),
		generator("b", "gas", 300),
		generator("c", "wind", 100),
		generator("d", "solar", 100),
		generator("e", "hydro", 50),
		generator("f", "oil", 30),
		generator("g", "biomass", 20),
	];
	await renderWithRouter({ initialLocation: NETWORK });
	expect(await rows()).toEqual([
		"coal400 MW40%",
		"gas300 MW30%",
		"wind100 MW10%",
		"solar100 MW10%",
		"hydro50 MW5%",
		"2 more50 MW5%",
	]);
	const body = await capacity();
	expect(body.getByText("2 more")).toHaveClass("text-muted-foreground");

	// Act
	await userEvent.click(body.getByRole("button", { name: /2 more/ }));

	// Assert
	expect(await rows()).toEqual([
		"coal400 MW40%",
		"gas300 MW30%",
		"wind100 MW10%",
		"solar100 MW10%",
		"hydro50 MW5%",
		"oil30 MW3%",
		"biomass20 MW2%",
	]);

	// Act
	await userEvent.click(body.getByRole("button", { name: "Show fewer" }));

	// Assert
	expect((await rows()).at(-1)).toBe("2 more50 MW5%");
});

test("a row with no carrier is drawn apart from one whose carrier is named empty", async () => {
	// Arrange. Decision 28 of #2801 keeps the two keys apart in storage, so the reader
	// must not merge them.
	components.generators = [
		generator("named", "", 250),
		generator("set", "wind", 750),
	];
	current = { ...current, component_counts: { generators: 2 } };
	server.use(
		getGetNetworkMockHandler(() => ({
			...current,
			metadata: {
				[`figure:${FIGURE_BY_TYPE.generators}`]: JSON.stringify({
					value: 1000,
					held_cells: 3,
					hash: figureHash(FIGURE_BY_TYPE.generators),
					rows: [
						{ key: null, value: 250 },
						{ key: "", value: 150 },
						{ key: "wind", value: 600 },
					],
				}),
				[`figure:${FIGURE_BY_TYPE.storage_units}`]: JSON.stringify({
					value: 0,
					held_cells: 0,
					hash: figureHash(FIGURE_BY_TYPE.storage_units),
					rows: [],
				}),
			},
		})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("1 GW");
	expect(await rows()).toEqual(["wind600 MW60%", "—250 MW25%", "—150 MW15%"]);
});

test("what the row cap dropped joins the total and the more row", async () => {
	// Arrange
	components.generators = [generator("a", "wind", 600)];
	current = { ...current, component_counts: { generators: 1 } };
	server.use(
		getGetNetworkMockHandler(() => ({
			...current,
			metadata: {
				[`figure:${FIGURE_BY_TYPE.generators}`]: JSON.stringify({
					value: 900,
					held_cells: 5,
					hash: figureHash(FIGURE_BY_TYPE.generators),
					rows: [{ key: "wind", value: 600 }],
					other_rows: { count: 3, value: 300 },
				}),
				[`figure:${FIGURE_BY_TYPE.storage_units}`]: JSON.stringify({
					value: 0,
					held_cells: 0,
					hash: figureHash(FIGURE_BY_TYPE.storage_units),
					rows: [],
				}),
			},
		})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("900 MW");
	expect(await rows()).toEqual(["wind600 MW67%", "3 more300 MW33%"]);
});

test("each carrier takes its colour from carriers, and one without a colour is drawn in grey", async () => {
	// Arrange
	components.generators = [
		generator("a", "coal", 600),
		generator("b", "gas", 400),
	];
	components.carriers = [carrier("coal", { color: "#ff0000" })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	const list = await body.findByRole("list", {
		name: "Installed capacity by carrier",
	});
	const [coal, gas] = within(list).getAllByRole("listitem");
	expect(coal?.firstElementChild).toHaveStyle({
		backgroundColor: "rgb(236, 19, 19)",
	});
	expect(gas?.firstElementChild).toHaveStyle({
		backgroundColor: "rgb(129, 129, 138)",
	});
});

test("while the reads load the card shows its title and a skeleton, and no total", async () => {
	// Arrange
	held = "carriers";
	components.generators = [generator("a", "coal", 600)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	expect(
		await body.findByRole("status", { name: "Loading installed capacity" }),
	).toBeVisible();
	expect(body.queryByText("600 MW")).not.toBeInTheDocument();
});

test("one failed read shows its detail and Try again, never a partial total", async () => {
	// Arrange
	failing = "carriers";
	components.generators = [generator("a", "coal", 600)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	expect(await body.findByText("The store is down.")).toBeVisible();
	expect(body.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(body.queryByText("600 MW")).not.toBeInTheDocument();
	expect(
		body.queryByRole("list", { name: "Installed capacity by carrier" }),
	).not.toBeInTheDocument();
});

test("Try again reads the failed type again and shows the total", async () => {
	// Arrange
	failing = "carriers";
	components.generators = [generator("a", "coal", 600)];
	await renderWithRouter({ initialLocation: NETWORK });
	const body = await capacity();
	await body.findByText("The store is down.");
	failing = null;

	// Act
	await userEvent.click(body.getByRole("button", { name: "Try again" }));

	// Assert
	expect(await rows()).toEqual(["coal600 MW100%"]);
});

test("a version that holds no capacity figure says a job is filling it", async () => {
	// Arrange. Every version stored before the release holds none (#2801, decision 5).
	components.generators = [generator("a", "coal", 600)];
	current = { ...current, component_counts: { generators: 1 } };
	server.use(
		getGetNetworkMockHandler(() => ({
			...current,
			metadata: { objective: 12 },
		})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	expect(
		await body.findByText(
			"Installed capacity is not worked out yet. A background job is filling it.",
		),
	).toBeVisible();
	expect(
		body.queryByRole("list", { name: "Installed capacity by carrier" }),
	).not.toBeInTheDocument();
});

test("a figure the write could not work out says so, and shows no total", async () => {
	// Arrange. Decision 30 of #2801: a stored null is a refusal, not a figure still coming.
	components.generators = [generator("a", "coal", 600)];
	current = { ...current, component_counts: { generators: 1 } };
	server.use(
		getGetNetworkMockHandler(() => ({
			...current,
			metadata: {
				...buildFigures({ generators: components.generators ?? [] }),
				[`figure:${FIGURE_BY_TYPE.storage_units}`]: JSON.stringify({
					value: null,
					held_cells: 0,
					hash: figureHash(FIGURE_BY_TYPE.storage_units),
					rows: null,
				}),
			},
		})),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	expect(
		await body.findByText(
			"Installed capacity could not be worked out for this version.",
		),
	).toBeVisible();
	expect(body.queryByText("600 MW")).not.toBeInTheDocument();
});

test("a network with no capacity has no Installed capacity section", async () => {
	// Arrange
	components.generators = [generator("a", "coal", 0)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await settled();
	expect(
		screen.queryByRole("heading", { name: "Installed capacity" }),
	).not.toBeInTheDocument();
});

test("a Calliope network has no Installed capacity section and reads none of its types", async () => {
	// Arrange
	current.framework = "calliope";

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await screen.findByRole("list", { name: "Facts" });
	expect(
		screen.queryByRole("heading", { name: "Installed capacity" }),
	).not.toBeInTheDocument();
	expect(
		reads.filter((url) =>
			READ.some((type) => url.pathname.endsWith(`/components/${type}`)),
		),
	).toHaveLength(0);
});

test("Visualisation goes to the network's Visualisation tab", async () => {
	// Arrange
	components.generators = [generator("a", "coal", 600)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	expect(
		body.getByRole("link", { name: "Visualisation" }).getAttribute("href"),
	).toBe(`${NETWORK}/visualisation`);
});

test("an earlier version reads its own carriers, and Visualisation keeps the version", async () => {
	// Arrange
	components.generators = [generator("a", "coal", 600)];

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v3` });

	// Assert
	expect(await total()).toBe("600 MW");
	const body = await capacity();
	expect(
		body.getByRole("link", { name: "Visualisation" }).getAttribute("href"),
	).toBe(`${NETWORK}/versions/v3/visualisation`);
	const own = reads.filter((url) =>
		READ.some((type) => url.pathname.endsWith(`/components/${type}`)),
	);
	expect(own).toHaveLength(READ.length);
	expect(own.every((url) => url.searchParams.get("version") === "v3")).toBe(
		true,
	);
});

test("leaving the page cancels a read still in flight", async () => {
	// Arrange
	held = "carriers";
	components.generators = [generator("a", "coal", 600)];
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await waitFor(() =>
		expect(
			reads.some((url) => url.pathname.endsWith("/components/carriers")),
		).toBe(true),
	);

	// Act
	await act(async () => router.navigate({ to: "/" }));

	// Assert
	await waitFor(() => expect(aborted).toEqual(["carriers"]));
});

test("Installed capacity sits below the facts in the side panel", async () => {
	// Arrange
	components.generators = [generator("a", "coal", 600)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const heading = await screen.findByRole("heading", {
		name: "Installed capacity",
	});
	const panel = screen.getByRole("complementary", {
		name: "Network at a glance",
	});
	expect(panel).toContainElement(heading);
	const facts = within(panel).getByRole("list", { name: "Facts" });
	expect(
		facts.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
});

test("the carriers are read at the version the figure came from", async () => {
	// Arrange. The figure rides on the network body, so the total and the colours beside
	// it come from one version however many versions land meanwhile.
	components.generators = [generator("a", "coal", 600)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("600 MW");
	expect(await rows()).toEqual(["coal600 MW100%"]);
	const own = reads.filter((url) =>
		READ.some((type) => url.pathname.endsWith(`/components/${type}`)),
	);
	expect(own).toHaveLength(READ.length);
	expect(own.every((url) => url.searchParams.get("version") === "v7")).toBe(
		true,
	);
});

test("a carrier colour that is not a colour, such as an image, is drawn in grey and never fetched", async () => {
	// Arrange
	components.generators = [generator("a", "coal", 600)];
	components.carriers = [
		carrier("coal", { color: "url(https://example.com/track.png)" }),
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	const list = await body.findByRole("list", {
		name: "Installed capacity by carrier",
	});
	const [coal] = within(list).getAllByRole("listitem");
	expect(coal?.firstElementChild).toHaveStyle({
		backgroundColor: "rgb(129, 129, 138)",
	});
	const section = list.closest("section") as HTMLElement;
	expect(section.innerHTML).not.toContain("url(");
	expect(section.innerHTML).not.toMatch(/background:/);
});

test("the bar fills its width when the total is under 1 MW", async () => {
	// Arrange
	components.generators = [generator("a", "coal", 0.8)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const body = await capacity();
	const list = await body.findByRole("list", {
		name: "Installed capacity by carrier",
	});
	const segments = [...(list.previousElementSibling?.children ?? [])];
	expect(segments).toHaveLength(1);
	expect(
		segments.reduce(
			(sum, segment) => sum + Number((segment as HTMLElement).style.flexGrow),
			0,
		),
	).toBeGreaterThanOrEqual(1);
});

test("when the shown version has been retired, the network is read again and the total comes from its new version", async () => {
	// Arrange
	retired = "v7";
	components.generators = [generator("a", "coal", 600)];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("600 MW");
	expect(reads.some((url) => url.searchParams.get("version") === "v8")).toBe(
		true,
	);
	expect(screen.queryByText("No such version.")).not.toBeInTheDocument();
});

test("on an earlier version a retired version stays the section's error", async () => {
	// Arrange
	retired = "v3";
	components.generators = [generator("a", "coal", 600)];
	let release = () => {};
	gate = new Promise((resolve) => {
		release = resolve;
	});
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v3` });
	await waitFor(() =>
		expect(reads.some((url) => url.searchParams.get("version") === "v3")).toBe(
			true,
		),
	);
	await new Promise((resolve) => setTimeout(resolve, 50));
	const before = latestReads;

	// Act
	release();

	// Assert
	expect(await (await capacity()).findByText("No such version.")).toBeVisible();
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(latestReads).toBe(before);
});

test.each([
	["notacolour", "rgb(129, 129, 138)"],
	["transparent", "rgb(129, 129, 138)"],
	["currentcolor", "rgb(129, 129, 138)"],
	["oklch(60% 0.1 120)", "oklch(60% 0.1 120)"],
])("a carrier colour of %s draws %s", async (colour, drawn) => {
	// Arrange
	components.generators = [generator("a", "coal", 600)];
	components.carriers = [carrier("coal", { color: colour })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const list = await (await capacity()).findByRole("list", {
		name: "Installed capacity by carrier",
	});
	const [coal] = within(list).getAllByRole("listitem");
	expect(coal?.firstElementChild).toHaveStyle({ backgroundColor: drawn });
});

test("a blank PyPSA network reads no components and never shows the capacity skeleton", async () => {
	// Arrange
	held = "generators";

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	await screen.findByRole("list", { name: "Facts" });
	expect(
		screen.queryByRole("status", { name: "Loading installed capacity" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("heading", { name: "Installed capacity" }),
	).not.toBeInTheDocument();
	expect(
		reads.filter((url) =>
			READ.some((type) => url.pathname.endsWith(`/components/${type}`)),
		),
	).toHaveLength(0);
});
