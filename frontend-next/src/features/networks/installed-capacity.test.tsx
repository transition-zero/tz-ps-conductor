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
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import { act } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";
const READ = ["generators", "storage_units", "carriers"];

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

function carrier(
	name: string,
	extra: Record<string, unknown> = {},
): ComponentBody {
	return { component_type: "Carrier", name, ...extra };
}

beforeEach(() => {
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
			const shown = { ...current, component_counts: counts };
			return asked === null ? shown : { ...shown, version_id: asked };
		}),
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
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			mcp_server: { is_available: false, reason: "configured", detail: "" },
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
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
		).toHaveLength(3),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("status", { name: "Loading installed capacity" }),
		).not.toBeInTheDocument(),
	);
}

test("capacity sums p_nom by carrier across generators and storage units, with each carrier's nice name, total and share", async () => {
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

test("more than 200 generators are read in one whole-type request and all summed", async () => {
	// Arrange
	components.generators = Array.from({ length: 250 }, (_, index) =>
		generator(`G${index}`, "solar", 10),
	);
	components.carriers = [carrier("solar", { nice_name: "Solar" })];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("2.5 GW");
	expect(await rows()).toEqual(["Solar2.5 GW100%"]);
	const generatorReads = reads.filter((url) =>
		url.pathname.endsWith("/components/generators"),
	);
	expect(generatorReads).toHaveLength(1);
	expect(generatorReads[0]?.searchParams.has("limit")).toBe(false);
});

test("a sixth carrier folds into 1 more, holding its capacity and share", async () => {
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
		"1 more50 MW5%",
	]);
	expect(
		errors.mock.calls.some((call) => String(call[0]).includes("same key")),
	).toBe(false);
	errors.mockRestore();
	const body = await capacity();
	expect(body.getByText("1 more")).toHaveClass("text-muted-foreground");
	expect(body.getByText("—")).not.toHaveClass("text-muted-foreground");
});

test("an omitted p_nom or carrier takes its type's default, and a non-finite p_nom is left out", async () => {
	// Arrange
	defaults.generators = { p_nom: 250, carrier: "gas" };
	components.generators = [
		{ component_type: "Generator", name: "sparse" },
		generator("unbounded", "wind", "Infinity"),
		generator("unknown", "wind", "NaN"),
		generator("set", "wind", 750),
	];

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("1 GW");
	expect(await rows()).toEqual(["wind750 MW75%", "gas250 MW25%"]);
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
	failing = "storage_units";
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

test("an earlier version reads its own components, and Visualisation keeps the version", async () => {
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
	expect(own).toHaveLength(3);
	expect(own.every((url) => url.searchParams.get("version") === "v3")).toBe(
		true,
	);
});

test("leaving the page cancels a read still in flight", async () => {
	// Arrange
	held = "generators";
	components.generators = [generator("a", "coal", 600)];
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await waitFor(() =>
		expect(
			reads.some((url) => url.pathname.endsWith("/components/generators")),
		).toBe(true),
	);

	// Act
	await act(() => router.navigate({ to: "/" }));

	// Assert
	await waitFor(() => expect(aborted).toEqual(["generators"]));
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

test("every read takes the shown network's version, so the total comes from one version even when a newer one lands", async () => {
	// Arrange
	components.generators = [generator("a", "coal", 600)];
	ahead = {
		generators: [generator("a", "coal", 600), generator("b", "gas", 5000)],
	};

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await total()).toBe("600 MW");
	expect(await rows()).toEqual(["coal600 MW100%"]);
	const own = reads.filter((url) =>
		READ.some((type) => url.pathname.endsWith(`/components/${type}`)),
	);
	expect(own).toHaveLength(3);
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
