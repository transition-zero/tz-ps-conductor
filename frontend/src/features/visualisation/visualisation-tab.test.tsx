import { focusManager, type QueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import { getListNetworkDashboardsQueryKey } from "@tz-ps-conductor/sdk/generated/dashboards/dashboards";
import type {
	Capabilities,
	Card,
	ChartCard,
	ComponentBody,
	Formula,
	GroupedValues,
	Network,
	TableCard,
	TypeGlyph,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworkMethodsMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunResponseMock } from "@tz-ps-conductor/sdk/generated/runs/runs.faker";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import axe from "axe-core";
import { delay, HttpResponse } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { HOURS, setWindow, stubPlotRect } from "@/components/chart/testing";
import { gridTestId } from "@/components/data-grid/testing";
import { editField } from "@/features/drafts/draft";
import { updateDraft } from "@/features/drafts/store";
import { blankChart, cardOf } from "@/features/visualisation/cards";
import {
	CARD_GAP,
	CARD_ROW,
	GROUPS_KEPT,
	PREFERRED_PLOT,
	SAVE_PAUSE,
	ZOOM_STRIP_ROWS,
} from "@/features/visualisation/constants";
import { rowsFor, cardWidth as widthOf } from "@/features/visualisation/grid";
import type { ChartSettings } from "@/features/visualisation/utils";
import { clipEvery } from "@/test/clipping";
import {
	DEFAULT_CARDS,
	dashboardsServer,
	OBJECTIVE_CARD,
	presetCard,
} from "@/test/dashboards";
import { captureDownloads } from "@/test/download";
import {
	act,
	cleanup,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const downloads = captureDownloads();

const chartRenders = vi.hoisted(() => new Map<string, number>());
vi.mock("@/features/visualisation/chart-card", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@/features/visualisation/chart-card")
		>();
	return {
		...actual,
		ChartCard(props: Parameters<typeof actual.ChartCard>[0]) {
			const { id } = props.settings;
			chartRenders.set(id, (chartRenders.get(id) ?? 0) + 1);
			return <actual.ChartCard {...props} />;
		},
	};
});

// The most positions over time the server answers; only its refusal steps a
// chart's resolution down.
let answerCap = Number.POSITIVE_INFINITY;

const PAGE = "/projects/gb/networks/zonal/visualisation";
const LABELS = HOURS.snapshots.map(({ label }) => label);
const TYPES: Record<string, string> = {
	generators: "Generator",
	buses: "Bus",
	lines: "Line",
	links: "Link",
	loads: "Load",
	storage_units: "StorageUnit",
	carriers: "Carrier",
};

let current: Network;
let fields: Record<string, string[]>;
let carriers: ComponentBody[];
let bodies: { body: ValueQuery; version: string | null }[];
let respond: (body: ValueQuery) => Promise<GroupedValues> | GroupedValues;
let cardWidth: number;
let resizers: { callback: ResizeObserverCallback; target: Element }[];
let dashboards: ReturnType<typeof dashboardsServer>;

function serve(cards: readonly Card[]) {
	dashboards = dashboardsServer([
		{ id: "default", name: "Overview", cards: [...cards] },
	]);
	server.use(...dashboards.handlers);
}

const savedIds = () =>
	dashboards.state.dashboards[0]?.cards.map(({ id }) => id);

function changeElsewhere(queryClient: QueryClient, cards: readonly Card[]) {
	dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
		...each,
		cards: [...cards],
	}));
	return act(() =>
		queryClient.invalidateQueries({
			queryKey: getListNetworkDashboardsQueryKey("gb", "zonal"),
		}),
	);
}

function stubIntersection() {
	const observers: {
		callback: IntersectionObserverCallback;
		targets: Element[];
	}[] = [];
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			targets: Element[] = [];
			constructor(public callback: IntersectionObserverCallback) {
				observers.push(this);
			}
			observe(target: Element) {
				this.targets.push(target);
			}
			unobserve() {}
			disconnect() {}
		},
	);
	return (inside: Element = document.body) =>
		act(() => {
			for (const observer of observers)
				for (const target of observer.targets)
					if (inside.contains(target))
						observer.callback(
							[{ target, isIntersecting: true } as IntersectionObserverEntry],
							observer as unknown as IntersectionObserver,
						);
		});
}

function problem(status: number, type: string, detail: string) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

function field(name: string) {
	const [template] = getGetFrameworkComponentTypeResponseMock().fields;
	return {
		...(template as NonNullable<typeof template>),
		name,
		display_name: name,
		...(["carrier", "bus", "co2_emissions"].includes(name) && {
			series_support: "none" as const,
		}),
		value_type:
			name === "carrier" || name === "bus"
				? ("string" as const)
				: ("float" as const),
		group: "basics" as const,
		default: null,
		is_output: false,
		references:
			name === "carrier"
				? {
						kind: "component" as const,
						component_types: ["Carrier"],
						type_from_field: null,
						component_type: null,
						strength: null,
						also_catalogue: false,
					}
				: null,
	};
}

const NO_MEASURES: Capabilities = {
	network_history: { is_available: true, reason: "configured", detail: "" },
	run_measures: {
		is_available: false,
		reason: "storage-keeps-no-measures",
		detail: "This storage keeps no measures.",
	},
	network_files: {
		is_available: true,
		reason: "configured",
		detail: "",
		formats: [],
	},
	mcp_server: { is_available: false, reason: "configured", detail: "" },
};

const EMISSIONS =
	"where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)";

function display(glyph: TypeGlyph = "generic") {
	return {
		glyph,
		rank: 0,
		visibility: "always" as const,
		section: { slug: "network" as const, rank: 0 },
		parent: null,
	};
}

function measure(name: string) {
	return {
		name,
		arguments: ["components"],
		description: "",
		unit: "MWh",
		dimensions: ["components" as const],
		component_types: null,
	};
}

// One group per key, and one point per position along the first.
function answer(body: ValueQuery): GroupedValues {
	const keys = body.group_by ?? [];
	const overTime = keys[0] === "time";
	const offset = body.time?.offset ?? 0;
	const limit = body.time?.limit ?? LABELS.length;
	const starts =
		body.time?.bucket_starts ??
		Array.from({ length: limit }, (_, index) => offset + index);
	const grouped = keys
		.filter((key) => key !== "time")
		.map((by) => ({ by, values: [`${by} a`], total: 1, has_other: false }));
	const length = overTime ? starts.length : 1;
	return {
		version_id: current.version_id ?? "v7",
		results_run_id: current.results_run_id ?? null,
		expression: body.expression ?? "",
		unit: "MW",
		varies_over_time: overTime,
		component_types: ["Generator"],
		aggregate: body.aggregate ?? "sum",
		time: overTime ? { offset, limit, reduced_by: "mean", starts } : null,
		keys: grouped,
		series: [
			{
				groups: grouped.slice(overTime ? 0 : 1).map(() => 0),
				values: Array.from({ length }, (_, index) => 10 + index),
				negative: null,
			},
		],
		ignored_page_keys: [],
		columns: [],
	};
}

// Real turns, which the faked setTimeout leaves running, for a request to reach the
// handler.
async function settle() {
	await act(async () => {
		for (let turn = 0; turn < 20; turn++)
			await new Promise((resolve) => setImmediate(resolve));
	});
}

// jsdom lays nothing out and has no Web Animations or IntersectionObserver, which dnd-kit
// reads: each card is 400px below the last, and none comes near the viewport.
function stubDrag() {
	const stubbed = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		const items = [...document.querySelectorAll("[data-chart-id]")];
		const index = items.indexOf(this);
		if (index >= 0) return new DOMRect(0, index * 400, 600, 380);
		return stubbed.call(this);
	};
	document.getAnimations = () => [];
	Element.prototype.animate = () =>
		({ finished: Promise.resolve() }) as unknown as Animation;
	stubIntersection();
	onTestFinished(() => {
		Element.prototype.getBoundingClientRect = stubbed;
		delete (document as Partial<Pick<Document, "getAnimations">>).getAnimations;
		delete (Element.prototype as Partial<Element>).animate;
	});
}

// jsdom lays nothing out, so the grid is 0px wide unless this says otherwise. The
// returned function widens or narrows it, as a window resize would.
function stubGridWidth(width: number) {
	let now = width;
	const stubbed = Object.getOwnPropertyDescriptor(
		Element.prototype,
		"clientWidth",
	) as PropertyDescriptor;
	Object.defineProperty(Element.prototype, "clientWidth", {
		configurable: true,
		get(this: Element) {
			return this.matches("[data-dashboard-grid]")
				? now
				: stubbed.get?.call(this);
		},
	});
	onTestFinished(() => {
		Object.defineProperty(Element.prototype, "clientWidth", stubbed);
	});
	return (next: number) => {
		now = next;
		act(() => {
			for (const { callback, target } of resizers)
				if (target.matches("[data-dashboard-grid]"))
					callback([{ target } as ResizeObserverEntry], {} as ResizeObserver);
		});
	};
}

async function pickUp(title: string) {
	const handle = within(await card(title)).getByRole("button", {
		name: `Drag ${title}`,
	});
	// dnd-kit sets up its live region a frame after the cards mount.
	await waitFor(() => expect(handle).toHaveAttribute("aria-describedby"));
	act(() => handle.focus());
	await userEvent.keyboard(" ");
}

// dnd-kit writes an announcement on the animation frame after the drag event. The
// dashboard tabs have a live region of their own.
async function announced(text: string) {
	await waitFor(async () => {
		await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
		expect(
			[...document.querySelectorAll('[id^="dnd-kit-announcement"]')].map(
				({ textContent }) => textContent,
			),
		).toContainEqual(expect.stringContaining(text));
	});
}

function sent(expression: string) {
	return bodies.filter(({ body }) => body.expression === expression);
}

// Leaves out the card's request for the whole period as modelled.
function windowsSent(expression: string) {
	return sent(expression).filter(
		({ body }) =>
			!(
				body.time?.offset === 0 &&
				body.time.limit === LABELS.length &&
				body.time.bucket_starts === undefined
			),
	);
}

function titles() {
	return screen
		.getAllByRole("heading", { level: 2 })
		.filter(
			(heading) =>
				heading.closest("[data-dashboard-grid]") &&
				!heading.closest("section[aria-label]"),
		)
		.map((heading) => heading.textContent);
}

function card(title: string | RegExp) {
	return screen.findByRole("region", { name: title });
}

beforeEach(() => {
	answerCap = Number.POSITIVE_INFINITY;
	dashboards = dashboardsServer();
	server.use(...dashboards.handlers);
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		results_run_id: null,
		timesteps: LABELS,
		component_counts: { generators: 1423, buses: 585, carriers: 2 },
		constraints: [],
		derived_values: [],
	});
	fields = {
		generators: [
			"p_nom",
			"p_max_pu",
			"marginal_cost",
			"capital_cost",
			"efficiency",
			"carrier",
			"bus",
			"p",
		],
		buses: ["marginal_price"],
		lines: ["s_nom", "s_nom_opt", "p0"],
		links: ["p_nom"],
		loads: ["p_set"],
		storage_units: ["p_nom", "max_hours", "state_of_charge"],
		carriers: ["co2_emissions"],
	};
	carriers = [];
	bodies = [];
	respond = answer;
	cardWidth = 600;
	stubPlotRect(600, 280);
	resizers = [];
	// A browser reports an observed element's size as soon as it is observed.
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(public callback: ResizeObserverCallback) {}
			observe(target: Element) {
				resizers.push({ callback: this.callback, target });
				if (target.matches('[data-slot="chart-card"]'))
					this.callback(
						[
							{
								target,
								contentRect: { width: cardWidth },
							} as ResizeObserverEntry,
						],
						this as unknown as ResizeObserver,
					);
			}
			unobserve() {}
			disconnect() {}
		},
	);
	server.use(
		// A pointer over the Solve tab preloads its route, which reads the solve methods.
		getListFrameworkMethodsMockHandler({ items: [] }),
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null ? current : { ...current, version_id: asked };
		}),
		getListFrameworkComponentTypesMockHandler(() => ({
			items: Object.entries(TYPES).map(([url_token, component_type]) => ({
				component_type,
				url_token,
				field_count: 1,
				display: display(url_token === "generators" ? "generator" : "generic"),
			})),
		})),
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const token = String(params.type);
			return {
				component_type: TYPES[token] ?? token,
				url_token: token,
				display: display(),
				fields: (fields[token] ?? []).map(field),
				port_families: [],
				referenced_by: [],
			};
		}),
		getGetFrameworkMeasuresMockHandler({
			measures: ["supply", "curtailment", "capex", "opex"].map(measure),
			built_ins: [],
		}),
		getListComponentsMockHandler(({ request, params }) => {
			const items = String(params.type) === "carriers" ? carriers : [];
			return {
				version_id: new URL(request.url).searchParams.get("version") ?? "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
		getGetRunMockHandler(({ params }) =>
			getGetRunResponseMock({
				id: String(params.id),
				status: "succeeded",
				solve_params: {},
			}),
		),
		getCheckNetworkDerivedValuesMockHandler({
			derived_values: [{ name: "formula", problems: [] }],
		}),
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			const version = new URL(request.url).searchParams.get("version");
			bodies.push({ body, version });
			if (
				(body.time?.bucket_starts?.length ?? body.time?.limit ?? 0) > answerCap
			)
				throw problem(
					422,
					"/problems/query-too-large",
					"This formula reads too many values.",
				);
			const result = await respond(body);
			return version === null ? result : { ...result, version_id: version };
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test("an unsolved network shows the input charts for the types it has, and no result chart", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Installed capacity by carrier" });
	expect(titles()).toEqual([
		"Installed capacity by carrier",
		"Capacity by bus, coloured by carrier",
		"Availability over time by carrier",
		"Marginal cost by carrier",
		"Capital cost by carrier",
	]);
});

test("a version with results shows its result charts first", async () => {
	// Arrange
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		component_counts: { generators: 1423, carriers: 2 },
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Dispatch over time by carrier" });
	expect(titles()).toEqual([
		"Dispatch over time by carrier",
		"Generation share by carrier",
		"Curtailment by carrier",
		"Emissions by carrier",
		"Investment cost by carrier",
		"Operating cost by carrier",
		"Installed capacity by carrier",
		"Capacity by bus, coloured by carrier",
		"Availability over time by carrier",
		"Marginal cost by carrier",
		"Capital cost by carrier",
	]);
});

test("a chart whose attribute or measure the registry does not hold is left out", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { generators: 1423, carriers: 2 },
	};
	fields.generators = ["p_nom", "carrier", "bus", "p", "efficiency"];
	fields.carriers = ["nice_name"];
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [measure("supply")],
			built_ins: [],
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Dispatch over time by carrier" });
	expect(titles()).toEqual([
		"Dispatch over time by carrier",
		"Generation share by carrier",
		"Installed capacity by carrier",
		"Capacity by bus, coloured by carrier",
	]);
});

test("a chart that reads a measure is left out where the server keeps no measures", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { generators: 1423, carriers: 2 },
	};
	server.use(getGetCapabilitiesMockHandler(NO_MEASURES));

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Dispatch over time by carrier" });
	expect(titles()).toEqual([
		"Dispatch over time by carrier",
		"Installed capacity by carrier",
		"Capacity by bus, coloured by carrier",
		"Availability over time by carrier",
		"Marginal cost by carrier",
		"Capital cost by carrier",
	]);
});

test("a preset that divides leaves out the components it would divide by zero", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { generators: 1423, carriers: 2 },
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await waitFor(() => expect(sent(EMISSIONS)).toHaveLength(1));
});

test("a chart over time on a network with no snapshots sends nothing and says why", async () => {
	// Arrange
	current = { ...current, timesteps: [] };

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("Availability over time by carrier");
	await within(chart).findByText("Nothing to chart");
	expect(chart).toHaveTextContent("This network has no snapshots.");
	expect(
		within(chart).getByRole("button", { name: "Show data" }),
	).toBeDisabled();
	expect(within(chart).getByRole("button", { name: "Export" })).toBeDisabled();
	await waitFor(() => expect(sent("Generator.marginal_cost")).toHaveLength(1));
	expect(sent("Generator.p_max_pu")).toEqual([]);
});

test("the tab waits for the network's carriers, and says when they cannot be read", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (String(params.type) === "carriers")
				throw problem(503, "/problems/store-unavailable", "The store is down.");
			return { version_id: "v7", items: [], total: 0, limit: null, offset: 0 };
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByText("The store is down.");
	expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
	expect(bodies).toEqual([]);
});

test("a card whose version was retired reads the network again, without its error, and asks for the new version", async () => {
	// Arrange
	let release = () => {};
	const reread = new Promise<void>((resolve) => {
		release = resolve;
	});
	respond = (body) => {
		if (current.version_id === "v7") {
			current = { ...current, version_id: "v8" };
			throw problem(404, "/problems/version-not-found", "No such version.");
		}
		return answer(body);
	};
	server.use(
		getGetNetworkMockHandler(async () => {
			if (current.version_id === "v8") await reread;
			return current;
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await waitFor(() => expect(current.version_id).toBe("v8"));
	await delay(100);
	expect(screen.queryByText("No such version.")).toBeNull();
	await act(async () => release());
	await waitFor(() => expect(bodies.at(-1)?.version).toBe("v8"));
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
});

test("a carriers read whose version was retired reads the network again", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { ...current.component_counts, carriers: 2 },
	};
	server.use(
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v7") {
				current = { ...current, version_id: "v8" };
				throw problem(404, "/problems/version-not-found", "No such version.");
			}
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect(new Set(bodies.map(({ version }) => version))).toEqual(
		new Set(["v8"]),
	);
});

test("a retirement reported while the network is being read reads it again once that read ends", async () => {
	// Arrange
	let fail = () => {};
	const failing = new Promise<void>((resolve) => {
		fail = resolve;
	});
	let failed = false;
	respond = async (body) => {
		if (!failed) {
			failed = true;
			await failing;
			throw problem(404, "/problems/version-not-found", "No such version.");
		}
		return answer(body);
	};
	let hold = false;
	let releaseRead: (() => void) | undefined;
	server.use(
		getGetNetworkMockHandler(async () => {
			const read = current;
			if (hold) {
				hold = false;
				await new Promise<void>((resolve) => {
					releaseRead = resolve;
				});
			}
			return read;
		}),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
	hold = true;
	void queryClient.refetchQueries({
		queryKey: getGetNetworkQueryKey("gb", "zonal"),
		exact: true,
	});
	await waitFor(() => expect(releaseRead).toBeDefined());
	current = { ...current, version_id: "v8" };

	// Act
	await act(async () => fail());
	await waitFor(() =>
		expect(
			queryClient
				.getQueryCache()
				.findAll({ type: "active" })
				.some(({ state }) => state.status === "error"),
		).toBe(true),
	);
	await act(async () => releaseRead?.());

	// Assert
	await waitFor(() => expect(bodies.at(-1)?.version).toBe("v8"));
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
});

test("a description that fails holds up no chart that does not read its type", async () => {
	// Arrange
	let refuse = true;
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const token = String(params.type);
			if (token === "buses" && refuse)
				throw problem(503, "/problems/store-unavailable", "The store is down.");
			return {
				component_type: TYPES[token] ?? token,
				url_token: token,
				display: display(),
				fields: (fields[token] ?? []).map(field),
				port_families: [],
				referenced_by: [],
			};
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect(screen.getByText("The store is down.")).toBeTruthy();
	refuse = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() =>
		expect(screen.queryByText("The store is down.")).toBeNull(),
	);
});

test("a description that fails for a type the network only references says so, with Try again", async () => {
	// Arrange
	current = { ...current, component_counts: { generators: 1423 } };
	let refuse = true;
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const token = String(params.type);
			if (token === "carriers" && refuse)
				throw problem(503, "/problems/store-unavailable", "The store is down.");
			return {
				component_type: TYPES[token] ?? token,
				url_token: token,
				display: display(),
				fields: (fields[token] ?? []).map(field),
				port_families: [],
				referenced_by: [],
			};
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect(await screen.findByText("The store is down.")).toBeTruthy();
	refuse = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() =>
		expect(screen.queryByText("The store is down.")).toBeNull(),
	);
});

test("a description that fails for the only type the charts read says so, with Try again", async () => {
	// Arrange
	current = { ...current, component_counts: { loads: 5 } };
	let refuse = true;
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const token = String(params.type);
			if (refuse)
				throw problem(503, "/problems/store-unavailable", "The store is down.");
			return {
				component_type: TYPES[token] ?? token,
				url_token: token,
				display: display(),
				fields: (fields[token] ?? []).map(field),
				port_families: [],
				referenced_by: [],
			};
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await screen.findByText("The store is down.")).toBeTruthy();
	refuse = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	await screen.findByRole("heading", { name: "Demand over time" });
	expect(screen.queryByText("The store is down.")).toBeNull();
});

test("a result card starts afresh when the version's results run changes", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	respond = async (body) => {
		if (
			current.results_run_id === "run-2" &&
			body.expression === "Bus.marginal_price"
		)
			await new Promise(() => {});
		return answer(body);
	};
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await within(await card("Nodal prices over time by bus")).findByRole("img", {
		name: "Nodal prices over time by bus",
	});

	// Act
	current = { ...current, results_run_id: "run-2" };
	await act(() =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
			exact: true,
		}),
	);

	// Assert
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(2));
	const chart = await card("Nodal prices over time by bus");
	await waitFor(() =>
		expect(
			within(chart).getByRole("status", { name: /^Loading/ }),
		).toBeTruthy(),
	);
	expect(
		within(chart).queryByRole("img", { name: "Nodal prices over time by bus" }),
	).toBeNull();
});

test("a card sends the request its settings describe, and prints its caption and limits", async () => {
	// Arrange
	carriers = [
		{
			component_type: "Carrier",
			name: "c0",
			nice_name: "Gas",
			color: "#d35050",
		},
	];
	respond = (body) =>
		body.expression === "Generator.p_nom" && body.group_by?.[0] === "bus"
			? {
					...answer(body),
					keys: [
						{
							by: "bus",
							values: Array.from({ length: 20 }, (_, index) => `bus ${index}`),
							total: 585,
							has_other: false,
						},
						{
							by: "carrier",
							values: Array.from({ length: 13 }, (_, index) => `c${index}`),
							total: 13,
							has_other: false,
						},
					],
					series: [0, 1, 12].map((carrier) => ({
						groups: [carrier],
						values: Array.from({ length: 20 }, () => 5),
						negative: Array.from({ length: 20 }, () => 0),
					})),
				}
			: answer(body);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("Capacity by bus, coloured by carrier");
	await within(chart).findByText(
		"Sum of p_nom by bus, coloured by carrier · largest 50 of 585",
	);
	expect(sent("Generator.p_nom").map(({ body }) => body)).toContainEqual({
		expression: "Generator.p_nom",
		group_by: ["bus", "carrier"],
		aggregate: "sum",
		limits: { bus: { count: GROUPS_KEPT[6] } },
		split_by_sign: true,
	});
	expect(
		within(chart).getByRole("button", { name: "Show all 585" }),
	).toBeVisible();
	expect(within(chart).queryByText(/^Largest .* by carrier$/)).toBeNull();
	expect(within(chart).getByText("Generators")).toBeTruthy();
	expect(within(chart).queryByText("1,423")).toBeNull();
	expect(within(chart).queryByText("Other")).toBeNull();
	expect(within(chart).getByText("Gas")).toBeTruthy();
});

test("a chart over time asks for its window in buckets that fit the card", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("Availability over time by carrier");
	await within(chart).findByText(
		"Average of p_max_pu across components, daily, coloured by carrier",
	);
	expect(sent("Generator.p_max_pu").map(({ body }) => body)).toEqual([
		{
			expression: "Generator.p_max_pu",
			group_by: ["time", "carrier"],
			aggregate: "mean",
			time: { offset: 0, limit: 48, bucket_starts: [0, 24] },
			limits: {},
			split_by_sign: false,
		},
	]);
});

test("a chart over time asks as modelled first, and steps down only once the server refuses it", async () => {
	// Arrange
	current = {
		...current,
		timesteps: Array.from({ length: 720 }, (_, hour) =>
			new Date(Date.UTC(2011, 0, 1, hour)).toISOString().slice(0, 16),
		),
	};
	answerCap = 100;
	serve([
		presetCard("availability", {
			type: "stacked-area",
			resolution: "as-modelled",
		}),
	]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const steps = (limit: number) =>
		sent("Generator.p_max_pu")
			.filter(({ body }) => body.time?.limit === limit)
			.map(({ body }) => body.time?.bucket_starts?.length ?? limit);
	await waitFor(() => {
		expect(steps(168)).toEqual([168, 7]);
		expect(steps(720)).toEqual([720, 30]);
	});
	expect(screen.queryByText("Too much data")).toBeNull();
});

const AS_MODELLED = presetCard("availability", { resolution: "as-modelled" });

function asModelled(timesteps: string[]) {
	current = { ...current, timesteps };
	serve([AS_MODELLED]);
}

test("a chart over hourly snapshots opens on the first week, and Reset zoom shows the whole period", async () => {
	// Arrange
	asModelled(
		Array.from({ length: 720 }, (_, hour) =>
			new Date(Date.UTC(2011, 0, 1, hour)).toISOString().slice(0, 16),
		),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("p_max_pu over time, coloured by carrier");
	await waitFor(() =>
		expect(
			within(chart).getByRole("button", { name: /^Time window/ }),
		).toHaveTextContent("1 Jan – 7 Jan 2011"),
	);

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Reset zoom" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(chart).getByRole("button", { name: /^Time window/ }),
		).toHaveTextContent("1 Jan – 30 Jan 2011"),
	);
	expect(sent("Generator.p_max_pu").map(({ body }) => body.time)).toEqual([
		{ offset: 0, limit: 168 },
		{ offset: 0, limit: 720 },
	]);
});

test("a chart whose first week holds no values opens on the whole period", async () => {
	// Arrange
	asModelled(
		Array.from({ length: 720 }, (_, hour) =>
			new Date(Date.UTC(2011, 0, 1, hour)).toISOString().slice(0, 16),
		),
	);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	respond = async (body) => {
		const answered = answer(body);
		if (body.time?.limit === 720) await held;
		return body.time?.limit === 168
			? {
					...answered,
					series: answered.series.map((series) => ({
						...series,
						values: series.values.map(() => null),
					})),
				}
			: answered;
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("p_max_pu over time, coloured by carrier");
	await waitFor(() =>
		expect(sent("Generator.p_max_pu").map(({ body }) => body.time)).toEqual([
			{ offset: 0, limit: 168 },
			{ offset: 0, limit: 720 },
		]),
	);
	await delay(50);
	expect(within(chart).queryByText("Nothing to chart")).toBeNull();
	expect(within(chart).getByRole("status", { name: /^Loading/ })).toBeTruthy();
	await act(async () => release());
	await waitFor(() =>
		expect(
			within(chart).getByRole("button", { name: /^Time window/ }),
		).toHaveTextContent("1 Jan – 30 Jan 2011"),
	);
	expect(
		within(chart).queryByRole("button", { name: "Reset zoom" }),
	).toBeNull();
});

test("a chart changed from outside after an empty first week tries the first week again", async () => {
	// Arrange
	asModelled(
		Array.from({ length: 720 }, (_, hour) =>
			new Date(Date.UTC(2011, 0, 1, hour)).toISOString().slice(0, 16),
		),
	);
	respond = (body) => {
		const answered = answer(body);
		return body.aggregate === "mean" && body.time?.limit === 168
			? {
					...answered,
					series: answered.series.map((series) => ({
						...series,
						values: series.values.map(() => null),
					})),
				}
			: answered;
	};
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("p_max_pu over time, coloured by carrier");
	const dates = () =>
		within(chart).getByRole("button", { name: /^Time window/ });
	await waitFor(() => expect(dates()).toHaveTextContent("1 Jan – 30 Jan 2011"));

	// Act
	await changeElsewhere(queryClient, [{ ...AS_MODELLED, aggregate: "sum" }]);

	// Assert
	await waitFor(() => expect(dates()).toHaveTextContent("1 Jan – 7 Jan 2011"));
});

test("a zoom stays on a chart changed from outside after an empty first week", async () => {
	// Arrange
	asModelled(
		Array.from({ length: 720 }, (_, hour) =>
			new Date(Date.UTC(2011, 0, 1, hour)).toISOString().slice(0, 16),
		),
	);
	respond = (body) => {
		const answered = answer(body);
		return body.time?.limit === 168
			? {
					...answered,
					series: answered.series.map((series) => ({
						...series,
						values: series.values.map(() => null),
					})),
				}
			: answered;
	};
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("p_max_pu over time, coloured by carrier");
	const dates = () =>
		within(chart).getByRole("button", { name: /^Time window/ });
	await waitFor(() => expect(dates()).toHaveTextContent("1 Jan – 30 Jan 2011"));
	await userEvent.click(dates());
	setWindow("2011-01-10T00:00", "2011-01-12T00:00");
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(dates()).toHaveTextContent("10 Jan – 12 Jan 2011"),
	);
	await delay(400);

	// Act
	await changeElsewhere(queryClient, [{ ...AS_MODELLED, aggregate: "sum" }]);

	// Assert
	const summed = () =>
		sent("Generator.p_max_pu")
			.filter(({ body }) => body.aggregate === "sum")
			.map(({ body }) => body.time);
	await waitFor(() =>
		expect(summed()).toContainEqual({ offset: 216, limit: 49 }),
	);
	expect(summed()).not.toContainEqual({ offset: 0, limit: 168 });
	await waitFor(() =>
		expect(dates()).toHaveTextContent("10 Jan – 12 Jan 2011"),
	);
	expect(within(chart).queryByText("Nothing to chart")).toBeNull();
	expect(
		within(chart).getByRole("button", { name: "Reset zoom" }),
	).toBeTruthy();
});

test("a chart moved back to As modelled from outside the card opens on its first week", async () => {
	// Arrange
	asModelled(
		Array.from({ length: 720 }, (_, hour) =>
			new Date(Date.UTC(2011, 0, 1, hour)).toISOString().slice(0, 16),
		),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	const at = (resolution: ChartCard["resolution"]) =>
		changeElsewhere(queryClient, [{ ...AS_MODELLED, resolution }]);
	const chart = await card("p_max_pu over time, coloured by carrier");
	const dates = () =>
		within(chart).getByRole("button", { name: /^Time window/ });
	await waitFor(() => expect(dates()).toHaveTextContent("1 Jan – 7 Jan 2011"));
	await at("daily");
	await waitFor(() => expect(dates()).toHaveTextContent("1 Jan – 30 Jan 2011"));

	// Act
	await at("as-modelled");

	// Assert
	await waitFor(() => expect(dates()).toHaveTextContent("1 Jan – 7 Jan 2011"));
	expect(
		within(chart).getByRole("button", { name: "Reset zoom" }),
	).toBeTruthy();
});

test("a chart over daily snapshots opens on the whole period", async () => {
	// Arrange
	asModelled(
		Array.from({ length: 365 }, (_, day) =>
			new Date(Date.UTC(2011, 0, 1 + day)).toISOString().slice(0, 10),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("p_max_pu over time, coloured by carrier");
	await within(chart).findByRole("img", {
		name: "p_max_pu over time, coloured by carrier",
	});
	expect(
		within(chart).queryByRole("button", { name: "Reset zoom" }),
	).toBeNull();
	expect(sent("Generator.p_max_pu").map(({ body }) => body.time)).toEqual([
		{ offset: 0, limit: 365 },
	]);
});

test("a chart over time whose labels are not dates captions the resolution it was answered at", async () => {
	// Arrange
	current = { ...current, timesteps: ["Peak", "Shoulder", "Off-peak"] };

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("Availability over time by carrier");
	await within(chart).findByText(
		"Average of p_max_pu across components, as modelled, coloured by carrier",
	);
	expect(sent("Generator.p_max_pu").map(({ body }) => body.time)).toEqual([
		{ offset: 0, limit: 3 },
	]);
});

test("an answer is never asked for again while the card shows it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	await waitFor(() => expect(bodies).toHaveLength(5));
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(Date.now() + 60 * 60_000);

	onTestFinished(() => focusManager.setFocused(undefined));

	// Act
	act(() => {
		focusManager.setFocused(false);
		focusManager.setFocused(true);
	});
	await delay(50);

	// Assert
	expect(bodies).toHaveLength(5);
});

test("a formula prints after an ƒ in its caption", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { generators: 1423 },
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("Curtailment by carrier");
	await within(chart).findByText("Sum of ƒ curtailment(Generator) by carrier");
	expect(sent("curtailment(Generator)").map(({ version }) => version)).toEqual([
		"v7",
	]);
});

test("each card draws its own state, and one card's failure holds up no other", async () => {
	// Arrange
	let tries = 0;
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	respond = async (body) => {
		switch (body.expression) {
			case "Generator.p_nom":
				if (body.group_by?.[0] === "bus") {
					await held;
					return answer(body);
				}
				tries += 1;
				if (tries === 1)
					throw problem(
						503,
						"/problems/store-unavailable",
						"The store is down.",
					);
				return answer(body);
			case "Generator.p_max_pu":
				return { ...answer(body), series: [] };
			case "Generator.marginal_cost":
				throw problem(
					422,
					"/problems/query-too-large",
					"This formula reads 23.2 million values.",
				);
			case "Generator.capital_cost":
				throw problem(
					422,
					"/problems/invalid-derived-values",
					"capital_cost is divided by zero.",
				);
			default:
				return answer(body);
		}
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const failed = await card("Installed capacity by carrier");
	await within(failed).findByText("The store is down.");
	const loading = await card("Capacity by bus, coloured by carrier");
	expect(
		within(loading).getByRole("status", { name: /^Loading/ }),
	).toBeTruthy();
	const empty = await card("Availability over time by carrier");
	await within(empty).findByText("Nothing to chart");
	const large = await card("Marginal cost by carrier");
	await within(large).findByText("Too much data");
	expect(
		within(large).getByText("This formula reads 23.2 million values."),
	).toBeTruthy();
	expect(within(large).getByText("Narrow it with a filter.")).toBeTruthy();
	const refused = await card("Capital cost by carrier");
	await within(refused).findByText("This formula could not be worked out");
	expect(refused).toHaveTextContent("capital_cost is divided by zero.");

	await userEvent.click(
		within(failed).getByRole("button", { name: "Try again" }),
	);
	await within(failed).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	await act(async () => release());
	await within(loading).findByRole("img", {
		name: "Capacity by bus, coloured by carrier",
	});
});

test("a window change sends one request after the pause, and keeps the old chart until the answer arrives", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	answerCap = 40;
	let release = () => {};
	respond = async (body) => {
		if (body.time?.offset === 2)
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});
	expect(
		windowsSent("Bus.marginal_price").map(({ body }) => body.time),
	).toEqual([{ offset: 0, limit: 48, bucket_starts: [0, 24] }]);
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");
	act(() => vi.advanceTimersByTime(349));
	await settle();

	// Assert
	expect(windowsSent("Bus.marginal_price")).toHaveLength(1);
	act(() => vi.advanceTimersByTime(1));
	await settle();
	expect(windowsSent("Bus.marginal_price")).toHaveLength(2);
	act(() => vi.advanceTimersByTime(1000));
	await settle();
	expect(windowsSent("Bus.marginal_price")).toHaveLength(2);
	expect(windowsSent("Bus.marginal_price")[1]?.body.time).toEqual({
		offset: 2,
		limit: 10,
	});
	expect(
		within(chart).getByRole("img", { name: "Nodal prices over time by bus" }),
	).toBeTruthy();
	expect(within(chart).queryByRole("status", { name: /^Loading/ })).toBeNull();
	await act(async () => release());
});

test("a failed zoom keeps the chart, and after Try again Reset zoom returns to the whole period", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	answerCap = 40;
	let failures = 1;
	respond = (body) => {
		if (body.time?.offset === 2 && failures-- > 0)
			throw problem(503, "/problems/store-unavailable", "The store is down.");
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");
	await userEvent.keyboard("{Escape}");
	await within(chart).findByText("The store is down.");
	expect(
		within(chart).getByRole("img", { name: "Nodal prices over time by bus" }),
	).toBeTruthy();

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Try again" }),
	);
	await waitFor(() =>
		expect(within(chart).queryByText("The store is down.")).toBeNull(),
	);
	await userEvent.click(
		within(chart).getByRole("button", { name: "Reset zoom" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(chart).getByRole("button", { name: /^Time window/ }),
		).toHaveTextContent("1 Jan – 2 Jan 2011"),
	);
	expect(
		within(chart).queryByRole("button", { name: "Reset zoom" }),
	).toBeNull();
	expect(
		windowsSent("Bus.marginal_price").map(({ body }) => body.time),
	).toEqual([
		{ offset: 0, limit: 48, bucket_starts: [0, 24] },
		{ offset: 2, limit: 10 },
		{ offset: 2, limit: 10 },
	]);
});

test("a window is checked against the answer it holds, not one shown while another is asked for", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	answerCap = 40;
	let release = () => {};
	respond = async (body) => {
		if (body.time?.offset === 24)
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");
	await waitFor(() =>
		expect(windowsSent("Bus.marginal_price")).toHaveLength(2),
	);
	setWindow("2011-01-02T00:00", "2011-01-02T09:00");
	await waitFor(() =>
		expect(windowsSent("Bus.marginal_price")).toHaveLength(3),
	);

	// Act
	setWindow("2011-01-01T04:00", "2011-01-01T09:00");

	// Assert
	await waitFor(() =>
		expect(
			windowsSent("Bus.marginal_price").map(({ body }) => body.time),
		).toEqual([
			{ offset: 0, limit: 48, bucket_starts: [0, 24] },
			{ offset: 2, limit: 10 },
			{ offset: 24, limit: 10 },
			{ offset: 4, limit: 6 },
		]),
	);
	await act(async () => release());
});

test("a pan from a window the server refused to one that fits asks as modelled again", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	answerCap = 40;
	respond = (body) => {
		if (body.time?.offset === 2 && body.time.bucket_starts === undefined)
			throw problem(
				422,
				"/problems/query-too-large",
				"This formula reads too many values.",
			);
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");
	await waitFor(() =>
		expect(windowsSent("Bus.marginal_price")).toHaveLength(3),
	);

	// Act
	setWindow("2011-01-02T00:00", "2011-01-02T09:00");

	// Assert
	await waitFor(() =>
		expect(windowsSent("Bus.marginal_price").at(-1)?.body.time).toEqual({
			offset: 24,
			limit: 10,
		}),
	);
});

test("a window the held points already cover at one per snapshot sends no request", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);

	// Act
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");
	await new Promise((resolve) => setTimeout(resolve, 400));

	// Assert
	expect(sent("Bus.marginal_price")).toHaveLength(1);
});

test("a card below the fold sends no request until it nears the viewport", async () => {
	// Arrange
	const intersect = stubIntersection();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Installed capacity by carrier" });
	expect(bodies).toEqual([]);
	const first = await card("Installed capacity by carrier");

	// Act
	intersect(first);

	// Assert
	await waitFor(() => expect(bodies).toHaveLength(1));
	expect(bodies[0]?.body.expression).toBe("Generator.p_nom");
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(bodies).toHaveLength(1);
});

test("a card whose answer is cached still draws nothing until it nears the viewport", async () => {
	// Arrange
	const intersect = stubIntersection();
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Installed capacity by carrier" });
	intersect();
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	await act(() =>
		router.navigate({
			href: "/projects/gb/networks/zonal/versions/v6/visualisation",
		}),
	);

	// Act
	await act(() => router.navigate({ href: PAGE }));

	// Assert
	const back = await card("Installed capacity by carrier");
	expect(within(back).getByRole("status", { name: /^Loading/ })).toBeTruthy();
	expect(
		within(back).queryByRole("img", { name: "Installed capacity by carrier" }),
	).toBeNull();
});

test("at most two chart requests run at once, in list order", async () => {
	// Arrange
	const releases: (() => void)[] = [];
	respond = async (body) => {
		await new Promise<void>((resolve) => releases.push(resolve));
		return answer(body);
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await waitFor(() => expect(bodies).toHaveLength(2));
	await delay(50);
	expect(bodies.map(({ body }) => body.group_by)).toEqual([
		["carrier"],
		["bus", "carrier"],
	]);
	await act(async () => releases.shift()?.());
	await waitFor(() => expect(bodies).toHaveLength(3));
	for (const release of releases) release();
	await waitFor(() => expect(bodies).toHaveLength(5));
});

test("a card sends the filter its applied rows describe, for its type, and says it in its title and caption", async () => {
	// Arrange
	carriers = [
		{ component_type: "Carrier", name: "onwind", nice_name: "Onshore wind" },
	];
	serve([
		presetCard("installed-capacity", {
			filter: {
				component_type: "Generator",
				match: "all",
				conditions: [
					{ key: "carrier", operator: "in", values: ["onwind"] },
					{ key: "bus", operator: "in", values: [] },
				],
			},
		}),
	]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const title = "Installed capacity by carrier for onshore wind";
	const filtered = await card(title);
	await within(filtered).findByRole("img", { name: title });
	expect(
		await within(filtered).findByText("Filtered to 1 carrier"),
	).toBeVisible();
	expect(sent("Generator.p_nom")[0]?.body.filter).toEqual({
		component_type: "Generator",
		match: "all",
		conditions: [{ key: "carrier", operator: "in", values: ["onwind"] }],
	});
});

test("the earlier-version route asks for that version", async () => {
	// Act
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});

	// Assert
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect(new Set(bodies.map(({ version }) => version))).toEqual(
		new Set(["v6"]),
	);
});

const PER_BUS: ChartSettings = {
	id: "per-bus",
	preset: null,
	result: false,
	componentType: "Generator",
	value: {
		id: "attribute:Generator.p_nom",
		name: "p_nom",
		expression: "Generator.p_nom",
		unit: null,
	},
	x: "carrier",
	colour: null,
	facet: "bus",
	aggregate: "sum",
	resolution: "as-modelled",
	type: "column",
	cols: 12,
	rows: 7,
	xLimit: "largest",
	filter: { match: "all", conditions: [] },
};

function withPerBus() {
	serve([...DEFAULT_CARDS, cardOf(PER_BUS)]);
}

// 20 buses when the request limits them, else 21; c0 holds the bus's number, c1 100.
function byBus(body: ValueQuery): GroupedValues {
	if (body.expression !== "Generator.p_nom" || body.group_by?.[0] !== "bus")
		return answer(body);
	const count = body.limits?.bus ? 20 : 21;
	return {
		...answer(body),
		keys: [
			{
				by: "bus",
				values: Array.from({ length: count }, (_, index) => `bus ${index}`),
				total: 21,
				has_other: false,
			},
			{ by: "carrier", values: ["c0", "c1"], total: 2, has_other: false },
		],
		series: [
			{
				groups: [0],
				values: Array.from({ length: count }, (_, index) => index + 1),
				negative: null,
			},
			{
				groups: [1],
				values: Array.from({ length: count }, () => 100),
				negative: null,
			},
		],
	};
}

function tableRequests() {
	return sent("Generator.p_nom").filter(
		({ body }) =>
			body.group_by?.[0] === "bus" && body.limits?.bus === undefined,
	);
}

function texts(elements: HTMLElement[]) {
	return elements.map((element) => element.textContent);
}

// The grid's role is on the page before its rows and headers are drawn.
async function findGrid(container: HTMLElement, name?: string) {
	const grid = await within(container).findByRole(
		"grid",
		name === undefined ? undefined : { name },
	);
	await within(grid).findAllByRole("gridcell");
	return grid;
}

function headers(grid: HTMLElement) {
	return within(grid)
		.getAllByRole("columnheader")
		.map((header) => header.textContent?.trim());
}

function gridRows(grid: HTMLElement) {
	return within(grid)
		.getAllByRole("row")
		.filter((row) => within(row).queryAllByRole("gridcell").length > 0)
		.map((row) => texts(within(row).getAllByRole("gridcell")));
}

test("Show data lists every group, from its own request sent only when opened", async () => {
	// Arrange
	respond = byBus;
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");
	await within(chart).findByRole("img", {
		name: "Capacity by bus, coloured by carrier",
	});
	expect(tableRequests()).toEqual([]);

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const table = await findGrid(chart, "Capacity by bus, coloured by carrier");
	expect(tableRequests().map(({ body }) => body)).toEqual([
		{
			expression: "Generator.p_nom",
			group_by: ["bus", "carrier"],
			aggregate: "sum",
			limits: {},
			split_by_sign: true,
		},
	]);
	expect(headers(table)).toEqual(["bus", "c0 MW", "c1 MW"]);
	const rows = gridRows(table);
	expect(rows).toHaveLength(21);
	expect(rows[20]).toEqual(["bus 20", "21", "100"]);
	const button = within(chart).getByRole("button", { name: "Hide data" });
	expect(button).toHaveAttribute("aria-expanded", "true");
	expect(
		document.getElementById(button.getAttribute("aria-controls") ?? ""),
	).toContainElement(table);
});

test("Show data's label columns do not sort, as text would put bus 10 before bus 2", async () => {
	// Arrange
	respond = byBus;
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const table = await findGrid(chart);
	const [bus, ...values] = within(table).getAllByRole("columnheader");
	expect(bus).not.toHaveAttribute("aria-sort");
	expect(values[0]).toHaveAttribute("aria-sort", "none");
});

test("a table refused as too large says so, and keeps the chart", async () => {
	// Arrange
	respond = (body) => {
		if (body.group_by?.[0] === "bus" && body.limits?.bus === undefined)
			throw problem(
				422,
				"/problems/query-too-large",
				"This formula reads 23.2 million values.",
			);
		return byBus(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");
	await within(chart).findByRole("img", {
		name: "Capacity by bus, coloured by carrier",
	});

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	expect(await within(chart).findByRole("alert")).toHaveTextContent(
		"Too much data",
	);
	expect(chart).toHaveTextContent("This formula reads 23.2 million values.");
	expect(
		within(chart).getByRole("img", {
			name: "Capacity by bus, coloured by carrier",
		}),
	).toBeTruthy();
});

test("a faceted chart's table leads with the facet, lists the panels the chart left out, and one column of the value when nothing colours it", async () => {
	// Arrange
	withPerBus();
	respond = (body) => {
		if (body.group_by?.join() !== "carrier,bus") return answer(body);
		const count = body.limits?.bus ? 12 : 13;
		return {
			...answer(body),
			keys: [
				{ by: "carrier", values: ["carrier a"], total: 1, has_other: false },
				{
					by: "bus",
					values: Array.from({ length: count }, (_, bus) => `bus ${bus}`),
					total: 13,
					has_other: false,
				},
			],
			series: Array.from({ length: count }, (_, bus) => ({
				groups: [bus],
				values: [bus + 1],
				negative: null,
			})),
		};
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("p_nom by carrier, per bus");

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const table = await findGrid(chart);
	expect(headers(table)).toEqual(["bus", "carrier", "Sum p_nom MW"]);
	const rows = gridRows(table);
	expect(rows).toHaveLength(13);
	expect(rows[12]).toEqual(["bus 12", "carrier a", "13"]);
	expect(
		sent("Generator.p_nom")
			.filter(({ body }) => body.group_by?.join() === "carrier,bus")
			.map(({ body }) => body.limits),
	).toContainEqual({});
});

test("Show data on a chart over time lists its snapshots, and follows a zoom", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);
	const table = await findGrid(chart);
	expect(headers(table)[0]).toBe("Time");
	expect(gridRows(table).map(([time]) => time)).toEqual(LABELS);
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);

	// Act
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");

	// Assert
	await waitFor(() =>
		expect(gridRows(table).map(([time]) => time)).toEqual(LABELS.slice(2, 12)),
	);
	expect(sent("Bus.marginal_price")).toHaveLength(1);
});

test("Full view shows the type and title, and Esc returns to the card's menu", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	const button = within(chart).getByRole("button", { name: "Full view" });

	// Act
	await userEvent.click(button);

	// Assert
	const dialog = await screen.findByRole("region", {
		name: "Generators · Installed capacity by carrier",
	});
	await within(dialog).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
	expect(within(dialog).queryByRole("button", { name: /actions$/ })).toBeNull();
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: / · / })).toBeNull(),
	);
	expect(document.activeElement).toBe(
		within(await card("Installed capacity by carrier")).getByRole("button", {
			name: "Installed capacity by carrier actions",
		}),
	);
});

test("a Customise change in full view shows on the card in the list", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		within(await card("Installed capacity by carrier")).getByRole("button", {
			name: "Full view",
		}),
	);
	const dialog = await screen.findByRole("region", {
		name: "Generators · Installed capacity by carrier",
	});
	await userEvent.click(
		within(dialog).getByRole("button", { name: /^Customise/ }),
	);
	const popover = await screen.findByRole("complementary", {
		name: "Customise",
	});

	// Act
	await userEvent.click(within(popover).getByLabelText("Aggregation"));
	await userEvent.click(await screen.findByRole("option", { name: "Average" }));
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	await screen.findByRole("region", { name: "Generators · p_nom by carrier" });
	await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: / · / })).toBeNull(),
	);
	const listed = await card("p_nom by carrier");
	await within(listed).findByText("Average of p_nom by carrier");
});

test("the table prints a small value in full beside a measured 0, and others to 3 decimals", async () => {
	// Arrange
	respond = (body) =>
		body.expression === "Generator.p_nom" && body.group_by?.join() === "carrier"
			? {
					...answer(body),
					keys: [
						{
							by: "carrier",
							values: ["wind", "gas", "coal"],
							total: 3,
							has_other: false,
						},
					],
					series: [
						{ groups: [], values: [0.0004, 0, 3166.98030901], negative: null },
					],
				}
			: answer(body);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const table = await findGrid(chart);
	expect(gridRows(table).map((row) => row.at(-1))).toEqual([
		"0.0004",
		"0",
		"3,166.98",
	]);
});

test("Show data controls its region before the table can be read", async () => {
	// Arrange
	stubIntersection();
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const button = within(chart).getByRole("button", { name: "Hide data" });
	expect(
		document.getElementById(button.getAttribute("aria-controls") ?? ""),
	).not.toBeNull();
	expect(bodies).toEqual([]);
});

test("an open table whose version was retired reads the network again, without its error", async () => {
	// Arrange
	let release = () => {};
	const reread = new Promise<void>((resolve) => {
		release = resolve;
	});
	respond = (body) => {
		const table =
			body.expression === "Generator.p_nom" &&
			body.limits?.carrier === undefined;
		if (table && current.version_id === "v7") {
			current = { ...current, version_id: "v8" };
			throw problem(404, "/problems/version-not-found", "No such version.");
		}
		return answer(body);
	};
	server.use(
		getGetNetworkMockHandler(async () => {
			if (current.version_id === "v8") await reread;
			return current;
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	await waitFor(() => expect(current.version_id).toBe("v8"));
	await delay(100);
	expect(screen.queryByText("No such version.")).toBeNull();
	await act(async () => release());
	await waitFor(() => expect(bodies.at(-1)?.version).toBe("v8"));
});

test("full view names the types its formula spans, and its header runs Customise, Show data, Export, Full view, then the menu", async () => {
	// Arrange
	respond = (body) => ({
		...answer(body),
		component_types: ["Generator", "StorageUnit"],
	});
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByText("Several types");

	const actions = within(chart)
		.getAllByRole("button", { hidden: true })
		.map((button) => button.getAttribute("aria-label") ?? button.textContent)
		.filter((name) => name !== null && !name.startsWith("Drag"));

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Full view" }),
	);

	// Assert
	const dialog = await screen.findByRole("region", {
		name: "Several types · Installed capacity by carrier",
	});
	expect(within(dialog).getByRole("button", { name: "Export" })).toBeVisible();
	expect(actions.slice(0, 5)).toEqual([
		expect.stringMatching(/^Customise/),
		"Show data",
		"Export",
		"Full view",
		"Installed capacity by carrier actions",
	]);
});

test("a long table holds every row in the grid", async () => {
	// Arrange
	respond = (body) => {
		if (body.group_by?.[0] !== "bus" || body.limits?.bus) return byBus(body);
		const buses = Array.from({ length: 600 }, (_, bus) => `bus ${bus}`);
		return {
			...answer(body),
			keys: [
				{ by: "bus", values: buses, total: 600, has_other: false },
				{ by: "carrier", values: ["c0"], total: 1, has_other: false },
			],
			series: [
				{ groups: [0], values: buses.map((_, bus) => bus), negative: null },
			],
		};
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const table = await findGrid(chart);
	// The header row and 600 rows; AG Grid draws at most 500 of them at once.
	await waitFor(() => expect(table).toHaveAttribute("aria-rowcount", "601"));
});

test("a zoom the drawn answer covers keeps the table at the drawn resolution while the finer answer is asked for", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	answerCap = 40;
	let release = () => {};
	respond = async (body) => {
		if (body.time?.offset === 2)
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);
	await findGrid(chart);
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);

	// Act
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");
	await waitFor(() =>
		expect(windowsSent("Bus.marginal_price")).toHaveLength(2),
	);

	// Assert
	expect(
		gridRows(within(chart).getByRole("grid")).map(([time]) => time),
	).toEqual(["2011-01-01 00:00"]);
	await act(async () => release());
});

test("a Customise change asks the table for the new chart, and shows none of the old values", async () => {
	// Arrange
	respond = (body) =>
		body.aggregate === "max" ? { ...answer(body), series: [] } : answer(body);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		within(await card("Installed capacity by carrier")).getByRole("button", {
			name: /^Customise/,
		}),
	);
	const popover = await screen.findByRole("complementary", {
		name: "Customise",
	});
	const chart = await card("Installed capacity by carrier");
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);
	const table = await findGrid(chart);
	expect(gridRows(table).map((row) => row.at(-1))).toEqual(["10"]);

	// Act
	await userEvent.click(within(popover).getByLabelText("Aggregation"));
	await userEvent.click(await screen.findByRole("option", { name: "Maximum" }));
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

	// Assert
	await waitFor(() =>
		expect(
			sent("Generator.p_nom").map(({ body }) => [body.aggregate, body.limits]),
		).toContainEqual(["max", {}]),
	);
	const changed = await card("p_nom by carrier");
	await waitFor(() =>
		expect(
			within(changed).queryByRole("status", { name: "Loading data" }),
		).toBeNull(),
	);
	expect(within(changed).queryAllByRole("gridcell", { hidden: true })).toEqual(
		[],
	);
});

// The table's own request for Installed capacity: no limit on the carriers.
const installedTable = (body: ValueQuery) =>
	body.expression === "Generator.p_nom" &&
	body.group_by?.join() === "carrier" &&
	body.limits?.carrier === undefined;

test("a table with no values says there is nothing to chart", async () => {
	// Arrange
	respond = (body) =>
		installedTable(body) ? { ...answer(body), series: [] } : answer(body);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	await within(chart).findByText("Nothing to chart");
	expect(chart).toHaveTextContent("No component gives this formula a value.");
	expect(within(chart).queryByRole("grid")).toBeNull();
});

test("a table the language refuses shows its message, with no Try again", async () => {
	// Arrange
	respond = (body) => {
		if (installedTable(body))
			throw problem(
				422,
				"/problems/invalid-derived-values",
				"p_nom is divided by zero.",
			);
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	await within(chart).findByText("This formula could not be worked out");
	expect(chart).toHaveTextContent("p_nom is divided by zero.");
	expect(within(chart).queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a faceted chart in full view asks for up to 40 panels", async () => {
	// Arrange
	withPerBus();
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("p_nom by carrier, per bus");
	await within(chart).findByRole("img", {
		name: "p_nom by carrier, per bus: bus a",
	});

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Full view" }),
	);

	// Assert
	await screen.findByRole("region", { name: / · / });
	await waitFor(() =>
		expect(
			sent("Generator.p_nom").map(({ body }) => body.limits),
		).toContainEqual({ carrier: { count: 100 }, bus: { count: 40 } }),
	);
	expect(sent("Generator.p_nom").map(({ body }) => body.limits)).toContainEqual(
		{ carrier: { count: 100 }, bus: { count: 12 } },
	);
});

test("the table and full view have no accessibility violations", async () => {
	// Arrange
	const { container } = await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);
	await findGrid(chart);
	expect((await axe.run(container)).violations).toEqual([]);

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Full view" }),
	);

	// Assert
	const dialog = await screen.findByRole("region", { name: / · / });
	await within(dialog).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect((await axe.run(dialog)).violations).toEqual([]);
});

async function cardMenu(title: string) {
	await userEvent.click(
		within(await card(title)).getByRole("button", { name: `${title} actions` }),
	);
	return screen.findByRole("menu");
}

async function choose(title: string, action: string) {
	await userEvent.click(
		within(await cardMenu(title)).getByRole("menuitem", { name: action }),
	);
}

async function widthMenu(title: string) {
	await userEvent.click(
		within(await cardMenu(title)).getByRole("menuitem", { name: "Width" }),
	);
	await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(2));
	return screen.getAllByRole("menu")[1] as HTMLElement;
}

const frameOf = (chart: HTMLElement) =>
	chart.closest<HTMLElement>("[data-chart-id]");

// jsdom folds a calc() as it is set.
function folded(width: string) {
	const probe = document.createElement("div");
	probe.style.width = width;
	return probe.style.width;
}

// The dashboard tabs scroll their open tab into view too.
async function openNew(kind: string) {
	const [add] = screen.getAllByRole("button", { name: "Add card" });
	await userEvent.click(add as HTMLElement);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: new RegExp(`^${kind}`) }),
	);
}

const addTo = () => screen.findByRole("button", { name: "Add to Overview" });

// A list closes after its popup has gone; the next click would otherwise land on it.
async function pickIn(
	panel: HTMLElement,
	label: string,
	option: string | RegExp,
) {
	await userEvent.click(within(panel).getByLabelText(label));
	await userEvent.click(await screen.findByRole("option", { name: option }));
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

function withFacts() {
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	server.use(
		getGetRunMockHandler(({ params }) =>
			getGetRunResponseMock({
				id: String(params.id),
				status: "succeeded",
				solve_params: {},
				facts: [
					{
						name: "objective",
						label: "Objective",
						value: 8_078_000_000,
						unit: null,
						description: "Total system cost",
					},
					{
						name: "solve_seconds",
						label: "Solve time",
						value: 10,
						unit: "s",
						description: "How long the solver took",
					},
				],
			}),
		),
	);
}

test("Add card offers each kind of card with a line on what it is", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	// The page's own, before the one after the last card.
	const [add] = screen.getAllByRole("button", { name: "Add card" });
	await userEvent.click(add as HTMLElement);

	// Assert
	expect(
		texts(within(await screen.findByRole("menu")).getAllByRole("menuitem")),
	).toEqual([
		"ChartBars, lines, areas or a pie",
		"TableSeveral formulas side by side",
		"MetricOne number: a run fact or a formula",
		"TextA heading and a short note",
	]);
});

test("Chart opens the editor on a new card at its own address, and Cancel leaves the dashboard as it was", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	const before = titles();

	// Act
	await openNew("Chart");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default/cards/new`),
	);
	expect(router.state.location.search).toEqual({ kind: "chart" });
	expect(await addTo()).toBeDisabled();
	expect(
		screen.getByRole("heading", { level: 1, name: "New chart" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
	expect(screen.queryByText("Saved")).toBeNull();
	await waitFor(() =>
		expect(
			within(
				screen.getByRole("complementary", { name: "Customise" }),
			).getByLabelText("Component"),
		).toHaveFocus(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	await pastSavePause();
	expect(puts()).toEqual([]);
	expect(titles()).toEqual(before);
});

test("Escape and Back from a new card leave no trace", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	await openNew("Text");
	await userEvent.type(await screen.findByLabelText("Heading"), "Notes");

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	await openNew("Metric");
	await addTo();
	act(() => router.history.back());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	expect(screen.queryByRole("button", { name: "Add to Overview" })).toBeNull();
	await pastSavePause();
	expect(puts()).toEqual([]);
	expect(screen.queryByRole("region", { name: "Notes" })).toBeNull();
});

test("Add puts a new chart on the dashboard once it has a value, saves it and returns", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	await openNew("Chart");
	const panel = await screen.findByRole("complementary", { name: "Customise" });
	await pickIn(panel, "Component", "Generators");
	expect(await addTo()).toBeDisabled();
	await pickIn(panel, "Value", /p_nom/);

	// Act
	await userEvent.click(await addTo());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	await pastSavePause();
	expect(puts()).toHaveLength(1);
	const cards = dashboards.state.dashboards[0]?.cards ?? [];
	expect(cards).toHaveLength(DEFAULT_CARDS.length + 1);
	expect(cards.at(-1)).toMatchObject({
		kind: "chart",
		component_type: "Generator",
		value: expect.objectContaining({ expression: "Generator.p_nom" }),
	});
});

test("a new metric reads a run fact, shown at its dashboard size, and Add puts it on the dashboard with no values:query", async () => {
	// Arrange
	withFacts();
	serve([presetCard("installed-capacity")]);
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Installed capacity by carrier" });

	// Act
	await openNew("Metric");

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "New metric" }),
	).toBeVisible();
	const panel = await screen.findByRole("complementary", { name: "Customise" });
	expect(within(panel).getByLabelText("Run fact")).toHaveTextContent(
		"Objective",
	);
	expect(within(panel).getByLabelText("Label")).toHaveValue("Objective");
	expect(
		within(panel).getByRole("switch", { name: "Show trend over time" }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		screen.getByText("Shown at the size it takes on the dashboard"),
	).toBeVisible();
	await waitFor(() =>
		expect(screen.getByRole("figure", { name: "Objective" })).toHaveTextContent(
			"8.078 × 109",
		),
	);

	// Act
	await pickIn(panel, "Run fact", "Solve time");
	expect(within(panel).getByLabelText("Label")).toHaveValue("Solve time");
	await userEvent.click(await addTo());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	expect(
		await screen.findByRole("figure", { name: "Solve time" }),
	).toHaveTextContent("10s");
	await pastSavePause();
	expect(savedIds()).toHaveLength(2);
	expect(dashboards.state.dashboards[0]?.cards.at(-1)).toMatchObject({
		kind: "metric",
		cols: 3,
		rows: 2,
		label: "Solve time",
		source: { kind: "run_fact", name: "solve_seconds" },
		trend: false,
	});
	expect(bodies.filter(({ body }) => body.group_by?.length === 0)).toEqual([]);
});

test("a text card is as tall as its heading and note: no top or bottom handle, and no height in its menu", async () => {
	// Arrange
	serve([
		{
			kind: "text",
			id: "context",
			cols: 6,
			rows: 4,
			heading: "Context",
			note: "One line.",
		},
		presetCard("installed-capacity"),
	]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const text = await card("Context");
	const slot = frameOf(text) as HTMLElement;
	const menu = await cardMenu("Context");

	// Assert
	expect(slot.style.height).toBe("");
	expect(frameOf(await card(/Installed capacity/))?.style.height).toBe(
		heightOf(7),
	);
	expect(
		[...slot.querySelectorAll("[data-resize]")].map((each) =>
			each.getAttribute("data-resize"),
		),
	).toEqual(["e", "w", "nw", "ne", "sw", "se"]);
	expect(within(menu).getByRole("menuitem", { name: "Width" })).toBeVisible();
	expect(within(menu).queryByRole("menuitem", { name: "Taller" })).toBeNull();
	expect(within(menu).queryByRole("menuitem", { name: "Shorter" })).toBeNull();
	expect(
		within(menu).queryByRole("menuitem", { name: "Fit height" }),
	).toBeNull();
});

test("a right-click on a text card opens its menu, with no height items", async () => {
	// Arrange
	serve([
		{
			kind: "text",
			id: "context",
			cols: 6,
			rows: 4,
			heading: "Context",
			note: "One line.",
		},
	]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	fireEvent.contextMenu(await card("Context"), { clientX: 120, clientY: 60 });

	// Assert
	expect(
		within(await screen.findByRole("menu"))
			.getAllByRole("menuitem")
			.map((each) => each.textContent),
	).toEqual(["Customise", "Width", "Duplicate", "Remove"]);
});

test("a right-click on a metric card opens its menu, and an item acts on it", async () => {
	// Arrange
	withFacts();
	serve([OBJECTIVE_CARD, presetCard("installed-capacity")]);
	await renderWithRouter({ initialLocation: PAGE });
	const objective = await screen.findByRole("figure", { name: "Objective" });

	// Act
	fireEvent.contextMenu(objective, { clientX: 60, clientY: 60 });
	const menu = await screen.findByRole("menu");
	expect(within(menu).getAllByRole("menuitem")[0]).toHaveTextContent(
		"Customise",
	);
	await userEvent.click(within(menu).getByRole("menuitem", { name: "Taller" }));

	// Assert
	await pastSavePause();
	expect(savedCard("objective")?.rows).toBe(OBJECTIVE_CARD.rows + 1);
});

test("a text card's corner changes its width only, and saves only the width", async () => {
	// Arrange
	stubResizable(0);
	serve([
		{
			kind: "text",
			id: "context",
			cols: 6,
			rows: 4,
			heading: "Context",
			note: "One line.",
		},
	]);
	await renderWithRouter({ initialLocation: PAGE });
	const slot = frameOf(await card("Context")) as HTMLElement;
	const corner = slot.querySelector('[data-resize="se"]') as HTMLElement;

	// Act
	fireEvent.pointerDown(corner, { clientX: 612, clientY: 404 });
	fireEvent.pointerMove(corner, { clientX: 812, clientY: 704 });

	// Assert
	expect(screen.getByText("2/3 wide")).toBeVisible();
	fireEvent.pointerUp(corner, { clientX: 812, clientY: 704 });
	await waitFor(() => expect(savedCard("context")).toMatchObject({ cols: 8 }));
	expect(savedCard("context")).toMatchObject({ rows: 4 });
});

test("an Add a card box follows the last card, and a card added from it goes at the end", async () => {
	// Arrange
	serve([presetCard("installed-capacity"), presetCard("marginal-cost")]);
	await renderWithRouter({ initialLocation: PAGE });
	const last = frameOf(await card("Marginal cost by carrier")) as HTMLElement;
	const box = (await screen.findByRole("heading", { name: "Add a card" }))
		.parentElement as HTMLElement;

	// Act
	await userEvent.click(within(box).getByRole("button", { name: "Add card" }));
	await userEvent.click(await screen.findByRole("menuitem", { name: /^Text/ }));
	await userEvent.type(screen.getByLabelText("Heading"), "Notes");
	await userEvent.click(await addTo());

	// Assert
	expect(
		last.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(box.closest("[data-dashboard-grid]")).toBeNull();
	await card("Notes");
	await pastSavePause();
	expect(savedIds()).toEqual([
		"installed-capacity",
		"marginal-cost",
		expect.any(String),
	]);
	expect(dashboards.state.dashboards[0]?.cards.at(-1)).toMatchObject({
		kind: "text",
		heading: "Notes",
	});
});

test("a text card shows its heading and note as typed, with HTML shown as text", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	await openNew("Text");
	expect(await addTo()).toBeDisabled();
	const note = "<b>Not bold</b> & <a href='x'>no link</a>";

	// Act
	await userEvent.type(screen.getByLabelText("Heading"), "Capacity and prices");
	await userEvent.type(screen.getByLabelText(/^Note/), note);

	// Assert
	expect(screen.getByText(`${note.length} of 280`)).toBeVisible();
	await userEvent.click(await addTo());
	const text = await card("Capacity and prices");
	expect(within(text).getByText(note)).toBeVisible();
	expect(text.querySelector("b, a")).toBeNull();
	await pastSavePause();
	expect(dashboards.state.dashboards[0]?.cards.at(-1)).toMatchObject({
		kind: "text",
		cols: 12,
		rows: 2,
		heading: "Capacity and prices",
		note,
	});
});

test("an existing metric opens in the editor from its menu, and saves as it changes", async () => {
	// Arrange
	withFacts();
	serve([OBJECTIVE_CARD, presetCard("installed-capacity")]);
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("figure", { name: "Objective" });
	await userEvent.click(
		screen.getByRole("button", { name: "Objective actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Customise" }),
	);
	const panel = await screen.findByRole("complementary", { name: "Customise" });

	// Act
	await userEvent.clear(within(panel).getByLabelText("Label"));
	await userEvent.type(within(panel).getByLabelText("Label"), "System cost");

	// Assert
	expect(screen.getByRole("button", { name: "Done" })).toBeVisible();
	await pastSavePause();
	expect(savedCard("objective")).toMatchObject({ label: "System cost" });
});

test("the Objective figure no longer sits above the cards, and the badges still do", async () => {
	// Arrange
	withFacts();
	serve([presetCard("installed-capacity")]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const summary = await screen.findByRole("region", { name: "Run summary" });
	expect(await within(summary).findByText("Succeeded")).toBeVisible();
	expect(screen.queryByRole("figure", { name: "Objective" })).toBeNull();
});

function withDefaultChanged(change: Partial<ChartCard>) {
	serve(
		DEFAULT_CARDS.map((each) =>
			each.id === "installed-capacity"
				? presetCard("installed-capacity", change)
				: each,
		),
	);
}

test("Reset to preset is in the menu of a changed default only, and a duplicate is not one", async () => {
	// Arrange
	withDefaultChanged({ aggregate: "mean" });
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	const changed = "p_nom by carrier";
	expect(
		within(await cardMenu("Marginal cost by carrier")).queryByRole("menuitem", {
			name: "Reset to preset",
		}),
	).toBeNull();
	await userEvent.keyboard("{Escape}");

	// Act
	await choose(changed, "Duplicate");

	// Assert
	const [original, copy] = screen.getAllByRole("region", { name: changed });
	expect(
		within(copy as HTMLElement).queryByRole("button", {
			name: "Customise, changed from its preset",
		}),
	).toBeNull();
	await userEvent.click(
		within(original as HTMLElement).getByRole("button", {
			name: `${changed} actions`,
		}),
	);
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Reset to preset",
		}),
	);
	expect(titles()[0]).toBe("Installed capacity by carrier");
});

test("Reset to preset is in the menu of a default whose only change is a filter, and clears it", async () => {
	// Arrange
	withDefaultChanged({
		filter: {
			component_type: "Generator",
			match: "all",
			conditions: [{ key: "carrier", operator: "in", values: ["x"] }],
		},
	});
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	await choose("Installed capacity by carrier for x", "Reset to preset");

	// Assert
	expect(titles()[0]).toBe("Installed capacity by carrier");
});

test("Duplicate and Width change the list, and save it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	await choose("Capacity by bus, coloured by carrier", "Duplicate");
	const widths = await widthMenu("Capital cost by carrier");
	await userEvent.click(
		within(widths).getByRole("menuitemradio", { name: "Full" }),
	);

	// Assert
	expect(titles()).toEqual([
		"Installed capacity by carrier",
		"Capacity by bus, coloured by carrier",
		"p_nom by bus, coloured by carrier",
		"Availability over time by carrier",
		"Marginal cost by carrier",
		"Capital cost by carrier",
	]);
	expect(
		within(widths).getByRole("menuitemradio", { name: "Full" }),
	).toHaveAttribute("aria-checked", "true");
	await waitFor(() => {
		const cards = dashboards.state.dashboards[0]?.cards ?? [];
		expect(cards).toHaveLength(DEFAULT_CARDS.length + 1);
		expect(cards.find(({ id }) => id === "capital-cost")?.cols).toBe(12);
	});
});

test("a card moved in one browser is in its new place after a reload in another", async () => {
	// Arrange
	stubDrag();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	await pickUp("Installed capacity by carrier");
	await announced(
		"Picked up Installed capacity by carrier, at position 1 of 5.",
	);
	await userEvent.keyboard("{ArrowDown}");
	await announced("Installed capacity by carrier is at position 2 of 5.");
	await userEvent.keyboard(" ");
	await waitFor(() =>
		expect(savedIds()?.indexOf("installed-capacity")).toBeGreaterThan(
			savedIds()?.indexOf("capacity-by-bus") ?? Number.POSITIVE_INFINITY,
		),
	);
	cleanup();

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	expect(titles()).toEqual([
		"Capacity by bus, coloured by carrier",
		"Installed capacity by carrier",
		"Availability over time by carrier",
		"Marginal cost by carrier",
		"Capital cost by carrier",
	]);
});

test("moving a card past one the version hides leaves the hidden card in its slot", async () => {
	// Arrange
	serve([
		presetCard("installed-capacity"),
		presetCard("dispatch"),
		presetCard("marginal-cost"),
	]);
	stubDrag();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Marginal cost by carrier" });

	// Act
	await pickUp("Installed capacity by carrier");
	await announced(
		"Picked up Installed capacity by carrier, at position 1 of 2.",
	);
	await userEvent.keyboard("{ArrowDown}");
	await announced("Installed capacity by carrier is at position 2 of 2.");
	await userEvent.keyboard(" ");

	// Assert
	await waitFor(() =>
		expect(savedIds()).toEqual([
			"marginal-cost",
			"dispatch",
			"installed-capacity",
		]),
	);
});

test("a right-click on a card opens its menu there, with the header's actions first", async () => {
	// Arrange
	serve([presetCard("installed-capacity"), presetCard("marginal-cost")]);
	await renderWithRouter({ initialLocation: PAGE });
	const installed = await card("Installed capacity by carrier");
	await card("Marginal cost by carrier");

	// Act
	fireEvent.contextMenu(
		within(installed).getByRole("heading", {
			name: "Installed capacity by carrier",
		}),
		{ clientX: 200, clientY: 120 },
	);

	// Assert
	const menu = await screen.findByRole("menu");
	expect(
		within(menu)
			.getAllByRole("menuitem")
			.map((each) => each.textContent),
	).toEqual([
		"Customise",
		"Show data",
		"Export",
		"Full view",
		"Width",
		"Taller",
		"Shorter",
		"Fit height",
		"Duplicate",
		"Remove",
	]);
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});

test.each([
	["Shift+F10", "{Shift>}{F10}{/Shift}"],
	["the context menu key", "{ContextMenu}"],
])("%s on a card's focused control opens its menu", async (_, keys) => {
	// Arrange
	serve([presetCard("installed-capacity")]);
	await renderWithRouter({ initialLocation: PAGE });
	const installed = await card("Installed capacity by carrier");
	act(() =>
		within(installed)
			.getByRole("button", { name: "Drag Installed capacity by carrier" })
			.focus(),
	);

	// Act
	await userEvent.keyboard(keys);

	// Assert
	expect(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Fit height",
		}),
	).toBeVisible();
});

test("an item of a card's right-click menu acts on that card", async () => {
	// Arrange
	serve([presetCard("installed-capacity"), presetCard("marginal-cost")]);
	await renderWithRouter({ initialLocation: PAGE });
	const marginal = await card("Marginal cost by carrier");

	// Act
	fireEvent.contextMenu(marginal, { clientX: 700, clientY: 300 });
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Remove",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Marginal cost by carrier" }),
		).toBeNull(),
	);
	expect(await card("Installed capacity by carrier")).toBeVisible();
	await pastSavePause();
	expect(savedIds()).toEqual(["installed-capacity"]);
});

test("Shorter is off at 5 rows, and Width lists the six widths with the card's own checked", async () => {
	// Arrange
	serve([
		presetCard("installed-capacity", { rows: 5 }),
		presetCard("marginal-cost", { rows: 6, cols: 4 }),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Marginal cost by carrier" });

	// Act
	const shortest = await cardMenu("Installed capacity by carrier");

	// Assert
	expect(
		within(shortest).getByRole("menuitem", { name: "Shorter" }),
	).toHaveAttribute("aria-disabled", "true");
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	expect(
		within(await cardMenu("Marginal cost by carrier")).getByRole("menuitem", {
			name: "Shorter",
		}),
	).not.toHaveAttribute("aria-disabled");
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	const widths = within(
		await widthMenu("Marginal cost by carrier"),
	).getAllByRole("menuitemradio");
	expect(texts(widths)).toEqual(["1/4", "1/3", "1/2", "2/3", "3/4", "Full"]);
	expect(
		widths
			.filter((item) => item.getAttribute("aria-checked") === "true")
			.map(({ textContent }) => textContent),
	).toEqual(["1/3"]);
});

const puts = () =>
	dashboards.state.requests.filter(({ method }) => method === "PUT");

const savedCard = (id: string) =>
	dashboards.state.dashboards[0]?.cards.find((each) => each.id === id);

const heightOf = (rows: number) =>
	`${rows * CARD_ROW + (rows - 1) * CARD_GAP}px`;

async function pastSavePause() {
	await act(() => new Promise((resolve) => setTimeout(resolve, SAVE_PAUSE)));
	await settle();
}

test("Width from the menu saves the new width once, and Taller and Shorter change the height a row at a time, from the keyboard", async () => {
	// Arrange
	serve([presetCard("installed-capacity")]);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const slot = frameOf(await card("Installed capacity by carrier"));
	act(() =>
		screen
			.getByRole("button", { name: "Installed capacity by carrier actions" })
			.focus(),
	);
	await user.keyboard("{Enter}");
	const menu = await screen.findByRole("menu");

	// Act
	act(() => within(menu).getByRole("menuitem", { name: "Width" }).focus());
	await user.keyboard("{ArrowRight}");
	await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(2));
	const widths = screen.getAllByRole("menu")[1] as HTMLElement;
	act(() => within(widths).getByRole("menuitemradio", { name: "2/3" }).focus());
	await user.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(puts()).toHaveLength(1));
	await pastSavePause();
	expect(puts()).toHaveLength(1);
	expect(savedCard("installed-capacity")).toMatchObject({ cols: 8, rows: 7 });
	await user.keyboard("{Escape}{Escape}");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	act(() =>
		screen
			.getByRole("button", { name: "Installed capacity by carrier actions" })
			.focus(),
	);
	await user.keyboard("{Enter}");
	const again = await screen.findByRole("menu");
	act(() => within(again).getByRole("menuitem", { name: "Taller" }).focus());
	await user.keyboard("{Enter}");
	expect(slot).toHaveAttribute("data-rows", "8");
	await user.keyboard("{Enter}");
	expect(slot).toHaveAttribute("data-rows", "9");
	act(() => within(again).getByRole("menuitem", { name: "Shorter" }).focus());
	await user.keyboard("{Enter}");
	expect(slot).toHaveAttribute("data-rows", "8");
	await waitFor(() =>
		expect(savedCard("installed-capacity")).toMatchObject({
			cols: 8,
			rows: 8,
		}),
	);
});

test("a card's height is its rows, and stays when its width changes and when its data loads", async () => {
	// Arrange
	serve([presetCard("installed-capacity", { rows: 7 })]);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	const slot = frameOf(chart);
	expect(slot?.style.height).toBe(heightOf(7));

	// Act
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	const drawn = slot?.style.height;
	await userEvent.click(
		within(await widthMenu("Installed capacity by carrier")).getByRole(
			"menuitemradio",
			{ name: "Full" },
		),
	);

	// Assert
	expect(drawn).toBe(heightOf(7));
	expect(slot).toHaveAttribute("data-cols", "12");
	expect(slot?.style.height).toBe(heightOf(7));
});

test("a chart by a category asks for as many groups as its width keeps, never for Other, and says so in its caption", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { generators: 1423, buses: 37, carriers: 2 },
	};
	serve([presetCard("capacity-by-bus", { cols: 3 })]);
	respond = (body) =>
		body.expression === "Generator.p_nom"
			? {
					...answer(body),
					keys: [
						{
							by: "bus",
							values: Array.from(
								{ length: Math.min(body.limits?.bus?.count ?? 37, 37) },
								(_, index) => `bus ${index}`,
							),
							total: 37,
							has_other: false,
						},
						{ by: "carrier", values: ["c0"], total: 1, has_other: false },
					],
					series: [
						{
							groups: [0],
							values: Array.from(
								{ length: Math.min(body.limits?.bus?.count ?? 37, 37) },
								() => 5,
							),
							negative: null,
						},
					],
				}
			: answer(body);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");
	await within(chart).findByText(
		"Sum of p_nom by bus, coloured by carrier · largest 25 of 37",
	);

	// Act
	await userEvent.click(
		within(await widthMenu("Capacity by bus, coloured by carrier")).getByRole(
			"menuitemradio",
			{ name: "1/2" },
		),
	);

	// Assert
	// Half width keeps 50, so all 37 show and the caption says nothing of a limit.
	await within(chart).findByText("Sum of p_nom by bus, coloured by carrier");
	const limits = sent("Generator.p_nom").map(({ body }) => body.limits?.bus);
	expect(limits).toContainEqual({ count: 25 });
	expect(limits).toContainEqual({ count: 50 });
	expect(limits).not.toContainEqual(expect.objectContaining({ other: true }));
});

test("a chart over time too short for its overview strip draws none, and draws one once it is tall enough", async () => {
	// Arrange
	serve([presetCard("availability", { rows: ZOOM_STRIP_ROWS - 1 })]);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Availability over time by carrier");
	await within(chart).findByRole("img", {
		name: "Availability over time by carrier",
	});
	expect(chart.querySelector('[data-slot="chart-overview"]')).toBeNull();
	expect(
		within(chart).getByRole("button", { name: /^Time window/ }),
	).toBeVisible();

	// Act
	const menu = await cardMenu("Availability over time by carrier");
	for (let step = 0; step < 3; step++)
		await userEvent.click(
			within(menu).getByRole("menuitem", { name: "Taller" }),
		);

	// Assert
	expect(frameOf(chart)).toHaveAttribute("data-rows", "9");
	await waitFor(() =>
		expect(chart.querySelector('[data-slot="chart-overview"]')).not.toBeNull(),
	);
	expect(
		within(chart).getByRole("button", { name: /^Time window/ }),
	).toBeVisible();
});

// A 1240px grid from x 0: a half-width card is 612px wide, and 7 rows are 404px tall.
// The card's left edge is at `left`; at 628 it is the right half of its row.
function stubResizable(left: number) {
	stubGridWidth(1240);
	const stubbed = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		if (this.matches("[data-dashboard-grid]"))
			return new DOMRect(0, 0, 1240, 2000);
		return this.matches("[data-chart-id]")
			? new DOMRect(left, 0, 612, 404)
			: stubbed.call(this);
	};
	onTestFinished(() => {
		Element.prototype.getBoundingClientRect = stubbed;
	});
}

async function resizable(title: string, left = 628) {
	stubResizable(left);
	serve([presetCard("installed-capacity", { cols: 6, rows: 7 })]);
	await renderWithRouter({ initialLocation: PAGE });
	const slot = frameOf(await card(title)) as HTMLElement;
	const handle = (edge: string) =>
		slot.querySelector(`[data-resize="${edge}"]`) as HTMLElement;
	return { slot, handle };
}

test("dragging a card's corner shows the size it snaps to, and saves that size once on release", async () => {
	// Arrange
	const { slot, handle } = await resizable("Installed capacity by carrier");

	// Act
	fireEvent.pointerDown(handle("se"), { clientX: 612, clientY: 404 });
	fireEvent.pointerMove(handle("se"), { clientX: 812, clientY: 464 });

	// Assert
	expect(screen.getByText("2/3 wide · 8 rows")).toHaveAttribute(
		"role",
		"status",
	);
	expect(slot.querySelector(".border-dashed")).toHaveStyle({
		height: heightOf(8),
	});
	expect(puts()).toEqual([]);
	fireEvent.pointerUp(handle("se"), { clientX: 812, clientY: 464 });
	expect(screen.queryByText("2/3 wide · 8 rows")).toBeNull();
	expect(slot).toHaveAttribute("data-cols", "8");
	expect(slot.style.height).toBe(heightOf(8));
	await waitFor(() => expect(puts()).toHaveLength(1));
	await pastSavePause();
	expect(puts()).toHaveLength(1);
	expect(savedCard("installed-capacity")).toMatchObject({ cols: 8, rows: 8 });
});

test("dragging a card's left edge to the left widens it", async () => {
	// Arrange
	const { slot, handle } = await resizable("Installed capacity by carrier");

	// Act
	fireEvent.pointerDown(handle("w"), { clientX: 628, clientY: 200 });
	fireEvent.pointerMove(handle("w"), { clientX: 428, clientY: 260 });

	// Assert
	expect(screen.getByText("2/3 wide · 7 rows")).toBeVisible();
	fireEvent.pointerUp(handle("w"), { clientX: 428, clientY: 260 });
	expect(slot).toHaveAttribute("data-cols", "8");
	await waitFor(() =>
		expect(savedCard("installed-capacity")).toMatchObject({
			cols: 8,
			rows: 7,
		}),
	);
});

test("dragging a card's left edge draws it growing leftwards from its right edge", async () => {
	// Arrange
	const { slot, handle } = await resizable("Installed capacity by carrier");
	const floating = slot.firstElementChild as HTMLElement;

	// Act
	fireEvent.pointerDown(handle("w"), { clientX: 628, clientY: 200 });
	fireEvent.pointerMove(handle("w"), { clientX: 428, clientY: 260 });

	// Assert
	const outline = slot.querySelector(".border-dashed") as HTMLElement;
	expect(outline.style.right).toBe("0px");
	expect(outline.style.left).toBe("");
	expect(Number.parseFloat(outline.style.width)).toBeCloseTo(
		widthOf(8, 1240),
		2,
	);
	expect(floating.style.right).toBe("0px");
	expect(floating.style.left).toBe("");
	expect(floating.style.width).toBe("812px");
});

test("a resized card follows the pointer, and its content lays out again every step and when the pointer rests", async () => {
	// Arrange
	stubResizable(628);
	serve([
		presetCard("installed-capacity", { cols: 6, rows: 7 }),
		presetCard("marginal-cost", { cols: 6, rows: 7 }),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	const slot = frameOf(
		await card("Installed capacity by carrier"),
	) as HTMLElement;
	await card("Marginal cost by carrier");
	await settle();
	const handle = slot.querySelector('[data-resize="se"]') as HTMLElement;
	const floating = slot.firstElementChild as HTMLElement;
	const content = () =>
		floating.firstElementChild?.firstElementChild as HTMLElement;
	chartRenders.clear();
	const boxes = new Set<string>();
	const layouts = new Set<string>();

	// Act
	fireEvent.pointerDown(handle, { clientX: 1240, clientY: 404 });
	for (let move = 1; move <= 10; move++) {
		fireEvent.pointerMove(handle, {
			clientX: 1240 - move * 4,
			clientY: 404 + move * 4,
		});
		boxes.add(`${floating.style.width} × ${floating.style.height}`);
		layouts.add(`${content().style.width} × ${content().style.height}`);
	}

	// Assert
	expect(boxes.size).toBe(10);
	expect(floating.style.width).toBe("572px");
	expect(layouts.size).toBe(2);
	expect(content().style.width).toBe("588px");
	expect(Object.fromEntries(chartRenders)).toEqual({});
	expect(screen.getByText("1/2 wide · 8 rows")).toBeVisible();
	const outline = slot.querySelector(".border-dashed") as HTMLElement;
	expect(outline.style.height).toBe(heightOf(8));
	await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
	expect(content().style.width).toBe("572px");
	expect(content().style.height).toBe("444px");
	fireEvent.pointerUp(handle, { clientX: 1200, clientY: 444 });
	await settle();
	expect(chartRenders.get("installed-capacity")).toBeGreaterThan(0);
});

test("dragging a card's left edge stops at the grid's left edge", async () => {
	// Arrange
	const { slot, handle } = await resizable(
		"Installed capacity by carrier",
		316,
	);
	const floating = slot.firstElementChild as HTMLElement;

	// Act
	fireEvent.pointerDown(handle("nw"), { clientX: 316, clientY: 0 });
	fireEvent.pointerMove(handle("nw"), { clientX: -500, clientY: 0 });

	// Assert
	expect(screen.getByText("3/4 wide · 7 rows")).toBeVisible();
	const outline = slot.querySelector(".border-dashed") as HTMLElement;
	expect(Number.parseFloat(outline.style.width)).toBeCloseTo(
		widthOf(9, 1240),
		2,
	);
	expect(floating.style.width).toBe("928px");
});

test("dragging a card's top edge draws it growing upwards from its bottom edge", async () => {
	// Arrange
	const { slot, handle } = await resizable("Installed capacity by carrier");
	const floating = slot.firstElementChild as HTMLElement;

	// Act
	fireEvent.pointerDown(handle("n"), { clientX: 900, clientY: 0 });
	fireEvent.pointerMove(handle("n"), { clientX: 900, clientY: -60 });

	// Assert
	const outline = slot.querySelector(".border-dashed") as HTMLElement;
	expect(outline.style.bottom).toBe("0px");
	expect(outline.style.top).toBe("");
	expect(outline.style.height).toBe(heightOf(8));
	expect(outline.style.left).toBe("0px");
	expect(floating.style.bottom).toBe("0px");
	expect(floating.style.height).toBe("464px");
});

test.each([
	["Escape", () => fireEvent.keyDown(document.body, { key: "Escape" })],
	[
		"a cancelled pointer",
		(handle: HTMLElement) => fireEvent.pointerCancel(handle),
	],
])(
	"%s during a resize puts the card back and saves nothing",
	async (_, stop) => {
		// Arrange
		const { slot, handle } = await resizable("Installed capacity by carrier");
		const width = slot.style.width;
		fireEvent.pointerDown(handle("se"), { clientX: 612, clientY: 404 });
		fireEvent.pointerMove(handle("se"), { clientX: 812, clientY: 464 });
		expect(screen.getByText("2/3 wide · 8 rows")).toBeVisible();

		// Act
		act(() => stop(handle("se")));
		fireEvent.pointerUp(handle("se"), { clientX: 812, clientY: 464 });

		// Assert
		expect(screen.queryByText("2/3 wide · 8 rows")).toBeNull();
		expect(slot.style.width).toBe(width);
		expect(slot.style.height).toBe(heightOf(7));
		expect(slot).toHaveAttribute("data-cols", "6");
		await pastSavePause();
		expect(puts()).toEqual([]);
	},
);

test("double-clicking a card's bottom edge and Fit height both give the plot its preferred height", async () => {
	// Arrange
	const HEADER = 45;
	const CONTENT = 600;
	serve([presetCard("installed-capacity"), presetCard("marginal-cost")]);
	await renderWithRouter({ initialLocation: PAGE });
	const fitted = async (title: string) => {
		const chart = await card(title);
		await within(chart).findByRole("img", { name: title });
		Object.defineProperty(chart.querySelector("header"), "offsetHeight", {
			value: HEADER,
		});
		Object.defineProperty(
			chart.querySelector(
				'[data-slot="chart-card-body"] [data-slot="scroll-area-viewport"] > div > div',
			),
			"offsetHeight",
			{ value: CONTENT },
		);
		return frameOf(chart) as HTMLElement;
	};
	const installed = await fitted("Installed capacity by carrier");
	const marginal = await fitted("Marginal cost by carrier");
	const chrome = CONTENT - PREFERRED_PLOT;
	const rows = rowsFor(HEADER + chrome + PREFERRED_PLOT + 2, 5);

	// Act
	fireEvent.doubleClick(
		installed.querySelector('[data-resize="s"]') as HTMLElement,
	);
	await choose("Marginal cost by carrier", "Fit height");

	// Assert
	expect(rows).not.toBe(7);
	expect(installed).toHaveAttribute("data-rows", String(rows));
	expect(marginal).toHaveAttribute("data-rows", String(rows));
	await waitFor(() => {
		expect(savedCard("installed-capacity")?.rows).toBe(rows);
		expect(savedCard("marginal-cost")?.rows).toBe(rows);
	});
});

test("a metric card keeps its place at its size and draws its figure", async () => {
	// Arrange
	withFacts();
	serve([OBJECTIVE_CARD, presetCard("installed-capacity")]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await card("Installed capacity by carrier");
	const metric = document.querySelector(
		`[data-chart-id="${OBJECTIVE_CARD.id}"]`,
	) as HTMLElement;
	await waitFor(() =>
		expect(within(metric).getByRole("figure")).toHaveTextContent(
			"Objective8.078 × 109",
		),
	);
	expect(metric.style.height).toBe(heightOf(OBJECTIVE_CARD.rows));
	expect(
		within(metric).getByRole("button", { name: "Drag Objective" }),
	).toBeInTheDocument();
});

test.each([3, 4] as const)(
	"a card %i twelfths wide and under 448px folds Customise into its menu",
	async (cols) => {
		// Arrange
		cardWidth = 400;
		serve([presetCard("installed-capacity", { cols })]);
		await renderWithRouter({ initialLocation: PAGE });
		const chart = await card("Installed capacity by carrier");

		// Act
		const menu = await cardMenu("Installed capacity by carrier");

		// Assert
		expect(
			within(chart.querySelector("header") as HTMLElement).getByRole("button", {
				name: "Customise",
			}),
		).toHaveClass("@max-md:hidden");
		expect(texts(within(menu).getAllByRole("menuitem")).slice(0, 4)).toEqual([
			"Customise",
			"Show data",
			"Export",
			"Full view",
		]);
		await userEvent.click(
			within(menu).getByRole("menuitem", { name: "Customise" }),
		);
		expect(
			await screen.findByRole("complementary", { name: "Customise" }),
		).toBeVisible();
	},
);

test("Remove acts at once, and an empty dashboard offers Add card", async () => {
	// Arrange
	current = { ...current, component_counts: { loads: 5 } };
	serve([presetCard("demand")]);
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Demand over time" });

	// Act
	await choose("Demand over time", "Remove");

	// Assert
	expect(
		screen.queryByRole("heading", { name: "Demand over time" }),
	).toBeNull();
	expect(screen.getByRole("heading", { name: "No cards yet" })).toBeVisible();
	expect(screen.queryByRole("heading", { name: "Add a card" })).toBeNull();
	await waitFor(() =>
		expect(
			screen.getAllByRole("button", { name: "Add card" })[0],
		).toHaveFocus(),
	);
	await waitFor(() => expect(savedIds()).toEqual([]));
});

test("Remove moves focus to the next card's menu", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	await choose("Installed capacity by carrier", "Remove");

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("button", {
				name: "Capacity by bus, coloured by carrier actions",
			}),
		).toHaveFocus(),
	);
});

test("a card is drawn at its own width only where the grid is wide enough, and keeps it", async () => {
	// Arrange
	const resizeGrid = stubGridWidth(1240);
	serve([
		presetCard("installed-capacity", { cols: 3 }),
		presetCard("marginal-cost", { cols: 8 }),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	const quarter = frameOf(await card("Installed capacity by carrier"));
	const twoThirds = frameOf(await card("Marginal cost by carrier"));
	const widths = () => [quarter?.style.width, twoThirds?.style.width];
	expect(widths()).toEqual([
		folded("calc((100% - 176px) / 12 * 3 + 32px)"),
		folded("calc((100% - 176px) / 12 * 8 + 112px)"),
	]);

	// Act
	resizeGrid(900);

	// Assert
	expect(widths()).toEqual([
		folded("calc((100% - 176px) / 12 * 6 + 80px)"),
		folded("calc((100% - 176px) / 12 * 12 + 176px)"),
	]);
	resizeGrid(600);
	expect(widths()).toEqual([
		folded("calc((100% - 176px) / 12 * 12 + 176px)"),
		folded("calc((100% - 176px) / 12 * 12 + 176px)"),
	]);
	expect(quarter).toHaveAttribute("data-cols", "3");
	expect(twoThirds).toHaveAttribute("data-cols", "8");
});

test("a card is moved by keyboard from its drag handle, and each step is announced", async () => {
	// Arrange
	stubDrag();
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await pickUp("Installed capacity by carrier");
	await announced(
		"Picked up Installed capacity by carrier, at position 1 of 5.",
	);
	await userEvent.keyboard("{ArrowDown}");
	await announced("Installed capacity by carrier is at position 2 of 5.");
	await userEvent.keyboard(" ");
	await announced("Installed capacity by carrier dropped at position 2 of 5.");

	// Assert
	await waitFor(() =>
		expect(titles().slice(0, 2)).toEqual([
			"Capacity by bus, coloured by carrier",
			"Installed capacity by carrier",
		]),
	);
	await waitFor(() =>
		expect(savedIds()?.indexOf("installed-capacity")).toBeGreaterThan(
			savedIds()?.indexOf("capacity-by-bus") ?? Number.POSITIVE_INFINITY,
		),
	);
});

test("Escape puts a dragged card back, and says where", async () => {
	// Arrange
	stubDrag();
	await renderWithRouter({ initialLocation: PAGE });
	await pickUp("Installed capacity by carrier");
	await userEvent.keyboard("{ArrowDown}");
	await announced("Installed capacity by carrier is at position 2 of 5.");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await announced(
		"Installed capacity by carrier was put back at position 1 of 5.",
	);
	expect(titles()[0]).toBe("Installed capacity by carrier");
});

test("a drag after Add card and after Remove announces the list as it is then", async () => {
	// Arrange
	stubDrag();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	await openNew("Text");
	await userEvent.type(await screen.findByLabelText("Heading"), "Notes");
	await userEvent.click(await addTo());

	// Act
	await pickUp("Notes");
	await announced("Picked up Notes, at position 6 of 6.");
	await userEvent.keyboard("{Escape}");
	await choose("Capital cost by carrier", "Remove");
	await choose("Notes", "Remove");
	await pickUp("Installed capacity by carrier");

	// Assert
	await announced(
		"Picked up Installed capacity by carrier, at position 1 of 4.",
	);
});

test("the ⋯ menu has no accessibility violations", async () => {
	// Arrange
	const { container } = await renderWithRouter({ initialLocation: PAGE });

	// Act
	const menu = await cardMenu("Installed capacity by carrier");

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
	expect((await axe.run(menu)).violations).toEqual([]);
});

test("the tab has no accessibility violations", async () => {
	// Arrange
	const { container } = await renderWithRouter({ initialLocation: PAGE });
	await within(await card("Installed capacity by carrier")).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});

test("a version without results says how many result charts are hidden, and shows no run summary", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByText(
			"7 result charts are hidden until this version is solved",
		),
	).toBeInTheDocument();
	expect(screen.queryByRole("figure", { name: "Objective" })).toBeNull();
});

test("a later failed run does not hide the results the version holds", async () => {
	// Arrange
	current = {
		...current,
		status: "failed",
		results_run_id: "run-1",
		component_counts: { generators: 1423, carriers: 2 },
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await card("Dispatch over time by carrier");
	expect(
		await within(
			screen.getByRole("region", { name: "Run summary" }),
		).findByText("Succeeded"),
	).toBeInTheDocument();
	expect(screen.queryByText(/result charts? (is|are) hidden/)).toBeNull();
});

test("while the draft has unsaved changes, one notice says the charts show the saved version", async () => {
	// Arrange
	act(() =>
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(
				draft,
				{ type: "generators", name: "g1" },
				"p_nom",
				20,
				undefined,
			),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findAllByText(
			"Charts show the saved version, not your unsaved changes.",
		),
	).toHaveLength(1);
});

test("on an unsolved version a failed measures read holds up no input chart, only the hidden count", async () => {
	// Arrange
	server.use(
		getGetFrameworkMeasuresMockHandler(() => {
			throw problem(503, "/problems/store-unavailable", "The store is down.");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await card("Installed capacity by carrier");
	expect(screen.queryByText("The store is down.")).toBeNull();
	expect(screen.queryByText(/result charts? (is|are) hidden/)).toBeNull();
});

test("an earlier version shows no unsaved-changes notice", async () => {
	// Arrange
	act(() =>
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(
				draft,
				{ type: "generators", name: "g1" },
				"p_nom",
				20,
				undefined,
			),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});

	// Assert
	await card("Installed capacity by carrier");
	expect(
		screen.queryByText(
			"Charts show the saved version, not your unsaved changes.",
		),
	).toBeNull();
});

test("a version whose every chart reads results still says how many are hidden", async () => {
	// Arrange
	fields.generators = ["p", "carrier"];
	current = { ...current, component_counts: { generators: 1423, carriers: 2 } };

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByText(
			/result charts? (is|are) hidden until this version is solved/,
		),
	).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Add card" })).toBeInTheDocument();
});

test("Show all on a bar chart grows it a row at a time, and scrolls it inside its plot under a value axis that stays in view", async () => {
	// Arrange
	const buses = Array.from({ length: 40 }, (_, index) => `bus ${index}`);
	serve([
		cardOf({
			...PER_BUS,
			id: "bars",
			x: "bus",
			facet: null,
			type: "bar",
			xLimit: "all",
		}),
	]);
	respond = (body) => ({
		...answer(body),
		keys: [{ by: "bus", values: buses, total: 40, has_other: false }],
		series: [{ groups: [], values: buses.map(() => 1), negative: null }],
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card(/by bus/);
	expect(
		await within(chart).findByRole("img", { name: "p_nom by bus" }),
	).toHaveAttribute("viewBox", "0 0 600 680");
	expect(chart.querySelector('[data-slot="chart-scroll"]')).toHaveStyle({
		maxHeight: `${PREFERRED_PLOT}px`,
	});
	const axis = chart.querySelector('[data-slot="chart-pinned-axis"]');
	expect(axis).toHaveClass("sticky");
	expect(axis).toHaveTextContent("0");
});

test("a filtered title the header cuts off shows its every clause on hover", async () => {
	// Arrange
	clipEvery(HTMLSpanElement);
	const words =
		"Installed capacity by carrier for coal, gas and oil, excluding x and y";
	serve([
		presetCard("installed-capacity", {
			filter: {
				component_type: "Generator",
				match: "all",
				conditions: [
					{ key: "carrier", operator: "in", values: ["coal", "gas", "oil"] },
					{ key: "bus", operator: "not in", values: ["x", "y"] },
				],
			},
		}),
	]);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const heading = await screen.findByRole("heading", { name: words });
	const title = heading.firstElementChild as HTMLElement;

	// Act
	act(() => {
		for (const { callback, target } of resizers)
			if (target === title) callback([], {} as ResizeObserver);
	});
	await user.hover(title);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(words),
	);
});

test("a card title the header cuts off shows in full on hover, and takes the keyboard's focus", async () => {
	// Arrange
	clipEvery(HTMLSpanElement);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const heading = await screen.findByRole("heading", {
		name: "Installed capacity by carrier",
	});
	const title = heading.firstElementChild as HTMLElement;

	// Act
	act(() => {
		for (const { callback, target } of resizers)
			if (target === title) callback([], {} as ResizeObserver);
	});
	await user.hover(title);

	// Assert
	expect(title).toHaveAttribute("tabindex", "0");
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Installed capacity by carrier"),
	);
	// Act
	await user.unhover(title);
	await waitFor(() =>
		expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull(),
	);
	act(() => title.focus());

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Installed capacity by carrier"),
	);
});

test("in full view Show data's grid is taller than in the card", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await userEvent.click(
		within(chart).getByRole("button", { name: "Full view" }),
	);
	const dialog = await screen.findByRole("region", { name: / · / });

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const table = await findGrid(dialog);
	expect(table.closest(".h-160")).not.toBeNull();
});

test("a card under 448px wide moves Show data and Full view into its menu, and its glyph names the type and count", async () => {
	// Arrange
	cardWidth = 400;
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");

	// Act
	await user.click(
		within(await cardMenu("Installed capacity by carrier")).getByRole(
			"menuitem",
			{ name: "Show data" },
		),
	);

	// Assert
	expect(await findGrid(chart)).toBeTruthy();
	expect(
		within(await cardMenu("Installed capacity by carrier")).getByRole(
			"menuitem",
			{ name: "Full view" },
		),
	).toBeVisible();
	await user.keyboard("{Escape}");
	const glyph = within(chart).getByRole("img", {
		name: "Generators",
	});
	act(() => glyph.focus());
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Generators"),
	);
	expect(within(chart).queryByText("Generators")).toBeNull();
});

test("Full view opened from a narrow card's menu gives the focus back to the menu button", async () => {
	// Arrange
	cardWidth = 400;
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await user.click(
		within(await cardMenu("Installed capacity by carrier")).getByRole(
			"menuitem",
			{ name: "Full view" },
		),
	);
	await screen.findByRole("button", { name: "Done" });
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(async () =>
		expect(
			within(await card("Installed capacity by carrier")).getByRole("button", {
				name: "Installed capacity by carrier actions",
			}),
		).toHaveFocus(),
	);
});

test("a card 448px wide or more keeps Show data and Full view in its header, not its menu", async () => {
	// Arrange
	cardWidth = 448;
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const menu = await cardMenu("Installed capacity by carrier");

	// Assert
	expect(
		within(menu).queryByRole("menuitem", { name: "Show data" }),
	).toBeNull();
	expect(
		within(menu).queryByRole("menuitem", { name: "Full view" }),
	).toBeNull();
});

test("a card under 672px wide names its icon-only Customise in a tooltip, with its change from the preset", async () => {
	// Arrange
	cardWidth = 600;
	serve([presetCard("installed-capacity", { aggregate: "mean" })]);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const customise = await screen.findByRole("button", {
		name: "Customise, changed from its preset",
	});

	// Act
	await user.hover(customise);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Customise · changed from preset"),
	);
});

test("a card under 672px wide keeps Show data named, with its tooltip", async () => {
	// Arrange
	cardWidth = 600;
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const show = within(await card("Installed capacity by carrier")).getByRole(
		"button",
		{ name: "Show data" },
	);

	// Act
	await user.hover(show);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Show data"),
	);
});

test("a card 672px wide or more gives its labelled Customise no tooltip", async () => {
	// Arrange
	cardWidth = 672;
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const customise = within(
		await card("Installed capacity by carrier"),
	).getByRole("button", { name: "Customise" });

	// Act
	await user.hover(customise);

	// Assert
	await settle();
	expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
});

const CARRIER_FILTER: ChartCard["filter"] = {
	component_type: "Generator",
	match: "all",
	conditions: [{ key: "carrier", operator: "in", values: ["x"] }],
};

function withCarrierFilter() {
	serve([presetCard("installed-capacity", { filter: CARRIER_FILTER })]);
}

test("a full-width card's Customise says in its tooltip how many filters are on", async () => {
	// Arrange
	cardWidth = 900;
	withCarrierFilter();
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const button = within(
		await card("Installed capacity by carrier for x"),
	).getByRole("button", { name: "Customise, 1 filter on" });

	// Act
	await user.hover(button);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Customise · 1 filter on"),
	);
});

test("a network that holds no carriers still offers the fields through a generator's carrier", async () => {
	// Arrange
	current = { ...current, component_counts: { generators: 3 } };
	withCarrierFilter();
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		within(await card("Installed capacity by carrier for x")).getByRole(
			"button",
			{ name: /^Customise/ },
		),
	);
	const drawer = await screen.findByRole("complementary", {
		name: "Customise",
	});
	await userEvent.click(within(drawer).getByRole("tab", { name: /^Filters/ }));

	// Act
	await userEvent.click(
		within(drawer).getByRole("combobox", { name: "Add filter" }),
	);

	// Assert
	expect(
		await screen.findByRole("option", {
			name: /^carrier co2_emissions carrier.co2_emissions/,
		}),
	).toBeTruthy();
});

test("Export offers a PNG, an SVG and a CSV", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await userEvent.click(within(chart).getByRole("button", { name: "Export" }));

	// Assert
	expect(
		texts(within(await screen.findByRole("menu")).getAllByRole("menuitem")),
	).toEqual(["Download PNG", "Download SVG", "Download CSV"]);
});

async function exportAs(chart: HTMLElement, item: string) {
	await userEvent.click(within(chart).getByRole("button", { name: "Export" }));
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

test("Download CSV saves every row of the Show data table, with plain numbers and ISO times, named for the network, title and day", async () => {
	// Arrange
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(2026, 10, 30, 9));
	const track = startUserpilot();
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	respond = (body) => {
		const answered = answer(body);
		return {
			...answered,
			series: answered.series.map((series) => ({
				...series,
				values: series.values.map((value) =>
					value === null ? null : Number(value) * 1234.5,
				),
			})),
		};
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});

	// Act
	await exportAs(chart, "Download CSV");

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe(
		"zonal - Nodal prices over time by bus - 2026-11-30.csv",
	);
	const lines = (await downloads[0]?.text)?.split("\r\n") ?? [];
	expect(lines).toHaveLength(49);
	expect(lines.slice(0, 3)).toEqual([
		"Time,component a MW",
		"2011-01-01T00:00,12345",
		"2011-01-01T01:00,13579.5",
	]);
	expect(lines[48]).toBe("2011-01-02T23:00,70366.5");
	expect(track.mock.calls).toEqual([
		["results_exported", { what: "chart", format: "csv" }],
	]);
});

test("a failed export says so in a toast with the reason, and the Export menu is offered again", async () => {
	// Arrange
	respond = (body) => {
		if (body.group_by?.[0] === "carrier" && body.limits?.carrier === undefined)
			throw problem(
				422,
				"/problems/query-too-large",
				"This formula reads too many values.",
			);
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await exportAs(chart, "Download CSV");

	// Assert
	expect(await screen.findByText("Could not export the chart.")).toBeVisible();
	expect(screen.getByText("This formula reads too many values.")).toBeVisible();
	expect(downloads).toEqual([]);
	expect(within(chart).getByRole("button", { name: "Export" })).toBeEnabled();
});

test("while an export is being made, its Export button is off", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	respond = async (body) => {
		if (body.group_by?.[0] === "carrier" && body.limits?.carrier === undefined)
			await held;
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await exportAs(chart, "Download CSV");

	// Assert
	await waitFor(() =>
		expect(
			within(chart).getByRole("button", { name: "Export" }),
		).toBeDisabled(),
	);
	release();
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(within(chart).getByRole("button", { name: "Export" })).toBeEnabled();
});

test("a card under 448px wide moves Export into its menu, as a submenu of the same three downloads", async () => {
	// Arrange
	cardWidth = 400;
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	const menu = await cardMenu("Installed capacity by carrier");
	await user.click(within(menu).getByRole("menuitem", { name: "Export" }));

	// Assert
	expect(texts(within(menu).getAllByRole("menuitem")).slice(0, 4)).toEqual([
		"Customise",
		"Show data",
		"Export",
		"Full view",
	]);
	await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(2));
	const submenu = screen.getAllByRole("menu")[1] as HTMLElement;
	expect(texts(within(submenu).getAllByRole("menuitem"))).toEqual([
		"Download PNG",
		"Download SVG",
		"Download CSV",
	]);
	act(() =>
		within(submenu).getByRole("menuitem", { name: "Download CSV" }).focus(),
	);
	await user.keyboard("{Enter}");
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toMatch(
		/^zonal - Installed capacity by carrier - \d{4}-\d{2}-\d{2}\.csv$/,
	);
});

test("Download SVG saves the chart drawn light, under its title and a subtitle of its type and caption", async () => {
	// Arrange
	document.documentElement.classList.add("dark");
	onTestFinished(() => document.documentElement.classList.remove("dark"));
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await exportAs(chart, "Download SVG");

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toMatch(/\.svg$/);
	const svg = new DOMParser().parseFromString(
		(await downloads[0]?.text) ?? "",
		"image/svg+xml",
	);
	const root = svg.documentElement;
	expect(root.getAttribute("width")).toBe("1200");
	expect(root.getAttribute("font-family")).toMatch(/sans-serif$/);
	const lines = [...root.querySelectorAll(":scope > svg > text")].map(
		(text) => text.textContent,
	);
	expect(lines.slice(0, 2)).toEqual([
		"Installed capacity by carrier",
		"Generators · Sum of p_nom by carrier",
	]);
	expect(lines.join()).not.toMatch(/2011/);
	expect(root.querySelectorAll(":scope > svg.ts-chart")).toHaveLength(1);
	expect(document.querySelector(".light[inert]")).toBeNull();
});

test("Download SVG of a chart over time names its date range on a line of its own", async () => {
	// Arrange
	current = { ...current, results_run_id: "run-1" };
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	await within(chart).findByRole("img", {
		name: "Nodal prices over time by bus",
	});

	// Act
	await exportAs(chart, "Download SVG");

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	const root = new DOMParser().parseFromString(
		(await downloads[0]?.text) ?? "",
		"image/svg+xml",
	).documentElement;
	const lines = [...root.querySelectorAll(":scope > svg > text")].map(
		(text) => text.textContent,
	);
	expect(lines[2]).toMatch(/^1 Jan.*2011$/);
	expect(lines[1]).not.toMatch(/2011/);
});

test("Download SVG wraps a title too long for one line, as the export frame does", async () => {
	// Arrange
	const rects = vi
		.spyOn(Range.prototype, "getBoundingClientRect")
		.mockImplementation(function (this: Range) {
			return new DOMRect(0, this.startOffset < 10 ? 0 : 20, 1, 1);
		});
	onTestFinished(() => rects.mockRestore());
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await exportAs(chart, "Download SVG");

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	const title = new DOMParser()
		.parseFromString((await downloads[0]?.text) ?? "", "image/svg+xml")
		.documentElement.querySelector(":scope > svg > text");
	expect(
		[...(title?.querySelectorAll("tspan") ?? [])].map(
			(line) => line.textContent,
		),
	).toEqual(["Installed", "capacity by carrier"]);
});

test("Download SVG of a chart limited to its largest groups says so under the plot", async () => {
	// Arrange
	respond = (body) =>
		body.expression === "Generator.p_nom" && body.group_by?.[0] === "bus"
			? {
					...answer(body),
					keys: [
						{
							by: "bus",
							values: Array.from({ length: 20 }, (_, index) => `bus ${index}`),
							total: 585,
							has_other: false,
						},
						{ by: "carrier", values: ["c0"], total: 13, has_other: false },
					],
					series: [
						{
							groups: [0],
							values: Array.from({ length: 20 }, () => 5),
							negative: Array.from({ length: 20 }, () => 0),
						},
					],
				}
			: answer(body);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");
	await within(chart).findByText(
		"Sum of p_nom by bus, coloured by carrier · largest 50 of 585",
	);

	// Act
	await exportAs(chart, "Download SVG");

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	const root = new DOMParser().parseFromString(
		(await downloads[0]?.text) ?? "",
		"image/svg+xml",
	).documentElement;
	const lines = [...root.querySelectorAll(":scope > svg > text")].map(
		(text) => text.textContent,
	);
	expect(lines).toEqual(
		expect.arrayContaining([
			"Generators · Sum of p_nom by bus, coloured by carrier · largest 50 of 585",
			"Largest 1 of 13 by carrier",
		]),
	);
	expect(lines.filter((line) => line?.startsWith("Top "))).toEqual([]);
});

test("Download SVG leaves out an entry hidden on the card", async () => {
	// Arrange
	respond = (body) =>
		body.group_by?.join() === "bus,carrier"
			? {
					...answer(body),
					keys: [
						{ by: "bus", values: ["bus 0"], total: 1, has_other: false },
						{
							by: "carrier",
							values: ["carrier a", "carrier b"],
							total: 2,
							has_other: false,
						},
					],
					series: [0, 1].map((carrier) => ({
						groups: [carrier],
						values: [carrier + 1],
						negative: null,
					})),
				}
			: answer(body);
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");
	await userEvent.click(
		await within(chart).findByRole("button", {
			name: "carrier a",
			pressed: true,
		}),
	);

	// Act
	await exportAs(chart, "Download SVG");

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	const root = new DOMParser().parseFromString(
		(await downloads[0]?.text) ?? "",
		"image/svg+xml",
	).documentElement;
	expect(
		root.querySelectorAll("svg.ts-chart rect[data-ts-key*=bar]"),
	).toHaveLength(1);
});

test("Download SVG of a faceted chart holds every panel, each under its title, in well-formed XML", async () => {
	// Arrange
	withPerBus();
	respond = (body) => {
		if (body.group_by?.join() !== "carrier,bus") return answer(body);
		return {
			...answer(body),
			keys: [
				{ by: "carrier", values: ["carrier a"], total: 1, has_other: false },
				{
					by: "bus",
					values: ["bus 0", "bus 1", "bus\f2"],
					total: 3,
					has_other: false,
				},
			],
			series: [0, 1, 2].map((bus) => ({
				groups: [bus],
				values: [bus + 1],
				negative: null,
			})),
		};
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("p_nom by carrier, per bus");
	await waitFor(() =>
		expect(chart.querySelectorAll("svg.ts-chart")).toHaveLength(3),
	);

	// Act
	await exportAs(chart, "Download SVG");

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	const root = new DOMParser().parseFromString(
		(await downloads[0]?.text) ?? "",
		"image/svg+xml",
	).documentElement;
	expect(root.querySelector("parsererror")).toBeNull();
	expect(root.querySelectorAll(":scope > svg.ts-chart")).toHaveLength(3);
	const lines = [...root.querySelectorAll(":scope > svg > text")].map(
		(text) => text.textContent,
	);
	expect(lines).toEqual(
		expect.arrayContaining(["bus 0", "bus 1", "bus\uFFFD2"]),
	);
});

test("a PNG the browser cannot draw says so, and points to the SVG", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await within(chart).findByRole("img", {
		name: "Installed capacity by carrier",
	});

	// Act
	await exportAs(chart, "Download PNG");

	// Assert
	expect(await screen.findByText("Could not export the chart.")).toBeVisible();
	expect(
		screen.getByText(
			"The browser could not draw the image. Try again, or download the SVG.",
		),
	).toBeVisible();
	expect(downloads).toEqual([]);
});

test("Customise opens the card's editor at its own address, and Back returns to the dashboard where it was scrolled", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	const scrolled = vi.spyOn(window, "scrollTo");
	onTestFinished(() => scrolled.mockRestore());

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Customise/ }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			`${PAGE}/default/cards/installed-capacity`,
		),
	);
	const editor = await screen.findByRole("region", {
		name: "Generators · Installed capacity by carrier",
	});
	expect(
		await screen.findByRole("complementary", { name: "Customise" }),
	).toBeVisible();
	expect(within(editor).queryByRole("button", { name: /actions$/ })).toBeNull();
	expect(
		within(editor).queryByRole("button", { name: "Full view" }),
	).toBeNull();
	expect(screen.queryByRole("dialog")).toBeNull();

	// Act
	await userEvent.click(
		within(editor).getByRole("button", { name: "Overview" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default`),
	);
	expect(await card("Installed capacity by carrier")).toBeVisible();
	expect(scrolled).not.toHaveBeenCalled();
});

test("Set up this chart opens the editor, and Full view opens it with the panel hidden until Customise brings it back", async () => {
	// Arrange
	serve([{ ...blankChart(), id: "blank" }, presetCard("installed-capacity")]);
	const { router } = await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		within(await card("New chart"))
			.getAllByRole("button", { name: "Customise" })
			.at(-1) as HTMLElement,
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/default/cards/blank`),
	);
	await userEvent.click(screen.getByRole("button", { name: "Done" }));

	// Act
	await userEvent.click(
		within(await card("Installed capacity by carrier")).getByRole("button", {
			name: "Full view",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ panel: "hidden" }),
	);
	await screen.findByRole("region", {
		name: "Generators · Installed capacity by carrier",
	});
	expect(screen.queryByRole("complementary", { name: "Customise" })).toBeNull();
	await userEvent.click(screen.getByRole("button", { name: "Customise" }));
	expect(
		await screen.findByRole("complementary", { name: "Customise" }),
	).toBeVisible();
	expect(router.state.location.search).toEqual({});
});

const CARRIER_WIND = { key: "carrier", operator: "in", values: ["wind"] };

const filtered = (
	filter: readonly object[] = [CARRIER_WIND],
	window?: { offset: number; length: number },
) =>
	`${PAGE}/default?filter=${encodeURIComponent(JSON.stringify(filter))}${
		window ? `&window=${encodeURIComponent(JSON.stringify(window))}` : ""
	}`;

// A line holds no carrier, so the page's carrier condition leaves it out.
function ignoringCarrierOnLines() {
	respond = (body) => ({
		...answer(body),
		ignored_page_keys:
			body.page_conditions?.length && body.expression?.startsWith("Line")
				? ["carrier"]
				: [],
	});
}

test("a page condition reaches every card's request, and a card whose type lacks the key says so", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { generators: 1423, lines: 4, carriers: 2 },
	};
	serve([presetCard("installed-capacity"), presetCard("line-capacity")]);
	ignoringCarrierOnLines();

	// Act
	await renderWithRouter({ initialLocation: filtered() });

	// Assert
	const lines = await card("Line capacity");
	expect(
		await within(lines).findByText("Not filtered by carrier"),
	).toBeVisible();
	const installed = await card("Installed capacity by carrier");
	await within(installed).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect(within(installed).queryByText(/Not filtered by/)).toBeNull();
	for (const expression of ["Generator.p_nom", "Line.s_nom"])
		expect(sent(expression).map(({ body }) => body.page_conditions)).toEqual([
			[CARRIER_WIND],
		]);
	expect(
		screen.getByRole("button", { name: "Remove the carrier filter" }),
	).toBeVisible();
});

test("Filter all cards adds a condition that takes effect once it has a value, and its chip removes it", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await card("Installed capacity by carrier");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Filter all cards" }),
	);
	const popover = await screen.findByRole("dialog", {
		name: "Filter all cards",
	});
	await userEvent.click(
		within(popover).getByRole("combobox", { name: "Add a condition" }),
	);
	expect(
		texts(await screen.findAllByRole("option")).map((text) =>
			text.replace(/\s+/g, " "),
		),
	).toEqual(["carrier carrier", "bus bus"]);
	await userEvent.click(screen.getByRole("option", { name: /^carrier/ }));

	// Assert
	expect(router.state.location.search).toEqual({});
	await userEvent.click(
		within(popover).getByRole("button", { name: "carrier values" }),
	);
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "carrier a" }),
	);
	await userEvent.click(screen.getByRole("button", { name: "Done" }));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({
			filter: [{ key: "carrier", operator: "in", values: ["carrier a"] }],
		}),
	);
	await userEvent.keyboard("{Escape}");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Remove the carrier filter" }),
	);

	// Assert
	await waitFor(() => expect(router.state.location.search).toEqual({}));
});

test("a card's filter counts carry the page's conditions too", async () => {
	// Arrange
	serve([presetCard("installed-capacity")]);
	await renderWithRouter({ initialLocation: filtered() });
	await userEvent.click(
		within(await card("Installed capacity by carrier")).getByRole("button", {
			name: /^Customise/,
		}),
	);
	const panel = await screen.findByRole("complementary", { name: "Customise" });

	// Act
	await userEvent.click(within(panel).getByRole("tab", { name: /^Filters/ }));

	// Assert
	await waitFor(() =>
		expect(bodies.filter(({ body }) => body.aggregate === "count")).not.toEqual(
			[],
		),
	);
	for (const { body } of bodies.filter(
		({ body }) => body.aggregate === "count",
	))
		expect(body.page_conditions).toEqual([CARRIER_WIND]);
});

test("the page filter and window are in the address, kept across dashboards and never saved", async () => {
	// Arrange
	dashboards = dashboardsServer([
		{
			id: "default",
			name: "Overview",
			cards: [presetCard("installed-capacity")],
		},
		{ id: "d2", name: "Costs", cards: [presetCard("marginal-cost")] },
	]);
	server.use(...dashboards.handlers);
	const window = { offset: 24, length: 24 };
	const { router } = await renderWithRouter({
		initialLocation: filtered([CARRIER_WIND], window),
	});
	await card("Installed capacity by carrier");

	// Act
	await userEvent.click(screen.getByRole("tab", { name: "Costs" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${PAGE}/d2`),
	);
	expect(router.state.location.search).toEqual({
		filter: [CARRIER_WIND],
		window,
	});
	await choose("Marginal cost by carrier", "Duplicate");
	await pastSavePause();
	expect(puts()).toHaveLength(1);
	expect(JSON.stringify(puts()[0]?.body)).not.toMatch(/wind|window|filter":\[/);
});

test("the page's window sets a chart over time's window, and Reset zoom returns to it", async () => {
	// Arrange
	current = { ...current, component_counts: { loads: 5 } };
	serve([presetCard("demand")]);
	const window = { offset: 6, length: 12 };

	// Act
	await renderWithRouter({ initialLocation: filtered([], window) });

	// Assert
	await card("Demand over time");
	await waitFor(() =>
		expect(
			windowsSent("Load.p_set").map(({ body }) => body.time),
		).toContainEqual({ offset: 6, limit: 12 }),
	);
	expect(
		within(await card("Demand over time")).queryByRole("button", {
			name: "Reset zoom",
		}),
	).toBeNull();
});

test("on a Calliope network the page's conditions are hidden and send nothing, and the time window shows", async () => {
	// Arrange
	current = { ...current, framework: "calliope" };
	serve([presetCard("installed-capacity", { preset: null })]);

	// Act
	await renderWithRouter({ initialLocation: filtered() });

	// Assert
	await card("p_nom by carrier");
	expect(screen.getByRole("button", { name: /^Time window/ })).toBeVisible();
	expect(
		screen.queryByRole("button", { name: /^Filter all cards/ }),
	).toBeNull();
	expect(
		screen.queryByRole("button", { name: "Remove the carrier filter" }),
	).toBeNull();
	await settle();
	expect(
		bodies.filter(({ body }) => body.page_conditions !== undefined),
	).toEqual([]);
});

test("a run-fact metric under a page filter says the filter does not reach it", async () => {
	// Arrange
	withFacts();
	serve([OBJECTIVE_CARD]);

	// Act
	await renderWithRouter({ initialLocation: filtered() });

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Page filter not applied: a run fact covers the whole network",
		}),
	).toBeVisible();
});

const attribute = (expression: string): Formula => ({
	id: `attribute:${expression}`,
	name: expression.split(".").at(-1) ?? "",
	expression,
	unit: null,
});

const RATIO: Formula = {
	id: "formula:Generator.marginal_cost / Generator.efficiency",
	name: "Cost per efficiency",
	expression: "Generator.marginal_cost / Generator.efficiency",
	unit: null,
};

const TABLE: TableCard = {
	kind: "table",
	id: "table",
	cols: 6,
	rows: 7,
	title: null,
	component_type: "Generator",
	group_by: "carrier",
	columns: [
		attribute("Generator.p_nom"),
		attribute("Generator.marginal_cost"),
		RATIO,
	],
	sort: { column: 0, descending: true },
	total: true,
	filter: null,
};

const TABLE_VALUES: Record<string, number[]> = {
	"Generator.p_nom": [10, 30, 20],
	"Generator.marginal_cost": [3, 1, 2],
	[RATIO.expression]: [0.5, 0.25, 0.75],
	"Generator.capital_cost": [7, 8, 9],
};

// One column per formula, over the carriers wind, solar and gas.
function tableAnswer(body: ValueQuery): GroupedValues {
	const formulas = body.expressions ?? [body.expression ?? ""];
	const column = (expression: string) => ({
		expression,
		unit: expression === "Generator.p_nom" ? "MW" : null,
		component_types: ["Generator"],
		series: [
			{
				groups: [],
				values: TABLE_VALUES[expression] ?? [1, 2, 3],
				negative: null,
			},
		],
	});
	const [first] = formulas.map(column);
	return {
		...answer(body),
		unit: first?.unit ?? null,
		keys: [
			{
				by: "carrier",
				values: ["wind", "solar", "gas"],
				total: 3,
				has_other: false,
			},
		],
		series: first?.series ?? [],
		columns: body.expressions ? formulas.map(column) : [],
	};
}

// The grid places rows by their row index, not by where they sit in the DOM.
const rowLabels = (grid: HTMLElement) =>
	within(grid)
		.getAllByRole("row")
		.filter((row) => within(row).queryAllByRole("gridcell").length > 0)
		.sort(
			(a, b) =>
				Number(a.getAttribute("aria-rowindex")) -
				Number(b.getAttribute("aria-rowindex")),
		)
		.map((row) => within(row).getAllByRole("gridcell")[0]?.textContent);

const tableBodies = () =>
	bodies.filter(
		({ body }) =>
			body.group_by?.[0] === "carrier" && body.aggregate !== "count",
	);

test("a table of three formulas loads with one request, sorted by its first, largest first, with a total that sums a summed column and is blank for a ratio", async () => {
	// Arrange
	respond = tableAnswer;
	serve([TABLE]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const table = await card("p_nom and 2 more by carrier");
	const grid = await findGrid(table);
	expect(headers(grid).map((text) => text?.replace(/\s+1$/, ""))).toEqual([
		"carrier",
		"p_nom (MW)",
		"marginal_cost",
		"Cost per efficiency",
	]);
	expect(gridRows(grid)).toEqual([
		["solar", "30", "1", "0.25"],
		["gas", "20", "2", "0.75"],
		["wind", "10", "3", "0.5"],
		["Total", "60", "6", ""],
	]);
	expect(tableBodies().map(({ body }) => body)).toEqual([
		{
			expressions: [
				"Generator.p_nom",
				"Generator.marginal_cost",
				RATIO.expression,
			],
			group_by: ["carrier"],
		},
	]);
});

test("clicking a table's column header sorts by it, saves the sort, and a reload keeps it", async () => {
	// Arrange
	respond = tableAnswer;
	serve([{ ...TABLE, total: false }]);
	await renderWithRouter({ initialLocation: PAGE });
	const grid = await findGrid(await card("p_nom and 2 more by carrier"));

	// Act
	await userEvent.click(
		within(
			within(grid).getByRole("columnheader", { name: /^marginal_cost/ }),
		).getByText("marginal_cost"),
	);

	// Assert
	await waitFor(() =>
		expect(rowLabels(grid)).toEqual(["wind", "gas", "solar"]),
	);
	await pastSavePause();
	expect(savedCard("table")).toMatchObject({
		sort: { column: 1, descending: true },
	});

	// Act
	cleanup();
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const reloaded = await findGrid(await card("p_nom and 2 more by carrier"));
	expect(rowLabels(reloaded)).toEqual(["wind", "gas", "solar"]);
	expect(
		within(reloaded)
			.getAllByRole("columnheader")
			.find((header) => header.textContent?.includes("marginal_cost")),
	).toHaveAttribute("aria-sort", "descending");
});

// Rows whose names sort differently as text and as numbers, and one with no name.
function namedRowsAnswer(body: ValueQuery): GroupedValues {
	return {
		...tableAnswer(body),
		keys: [
			{
				by: "bus",
				values: ["DE0 10", "DE0 2", null, "AL0 0"],
				total: 4,
				has_other: false,
			},
		],
	};
}

test.each([
	[false, ["AL0 0", "DE0 2", "DE0 10", "—"]],
	[true, ["DE0 10", "DE0 2", "AL0 0", "—"]],
])(
	"a table sorted by its rows orders their names naturally, empty last (descending %s)",
	async (descending, order) => {
		// Arrange
		respond = namedRowsAnswer;
		serve([{ ...TABLE, total: false, sort: { column: null, descending } }]);

		// Act
		await renderWithRouter({ initialLocation: PAGE });

		// Assert
		const grid = await findGrid(await card("p_nom and 2 more by carrier"));
		expect(rowLabels(grid)).toEqual(order);
		expect(within(grid).getAllByRole("columnheader")[0]).toHaveAttribute(
			"aria-sort",
			descending ? "descending" : "ascending",
		);
	},
);

test("clicking a table's rows header sorts by their names, A to Z, and saves it", async () => {
	// Arrange
	respond = namedRowsAnswer;
	serve([{ ...TABLE, total: false }]);
	await renderWithRouter({ initialLocation: PAGE });
	const grid = await findGrid(await card("p_nom and 2 more by carrier"));

	// Act
	await userEvent.click(
		within(
			within(grid).getAllByRole("columnheader")[0] as HTMLElement,
		).getByText("carrier"),
	);

	// Assert
	await waitFor(() =>
		expect(rowLabels(grid)).toEqual(["AL0 0", "DE0 2", "DE0 10", "—"]),
	);
	await pastSavePause();
	expect(savedCard("table")).toMatchObject({
		sort: { column: null, descending: false },
	});
});

test("Sort by offers the rows first, then the formulas, and the order reads for each", async () => {
	// Arrange
	respond = tableAnswer;
	serve([{ ...TABLE, sort: { column: null, descending: false } }]);
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await tableEditor();

	// Act
	await userEvent.click(
		within(panel).getByRole("combobox", { name: /Sort by/ }),
	);
	const sortBy = texts(await screen.findAllByRole("option"));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	await userEvent.click(within(panel).getByRole("combobox", { name: /Order/ }));
	const byRows = texts(await screen.findAllByRole("option"));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	await pickIn(panel, "Sort by", "marginal_cost");
	await userEvent.click(within(panel).getByRole("combobox", { name: /Order/ }));
	const byFormula = texts(await screen.findAllByRole("option"));

	// Assert
	expect(sortBy).toEqual([
		"carrier",
		"p_nom",
		"marginal_cost",
		"Cost per efficiency",
	]);
	expect(byRows).toEqual(["A to Z", "Z to A"]);
	expect(byFormula).toEqual(["Largest first", "Smallest first"]);
	await pastSavePause();
	expect(savedCard("table")).toMatchObject({
		sort: { column: 1, descending: true },
	});
});

test("Export on a table offers CSV alone, of exactly the rows and columns shown", async () => {
	// Arrange
	respond = tableAnswer;
	serve([TABLE]);
	await renderWithRouter({ initialLocation: PAGE });
	const table = await card("p_nom and 2 more by carrier");
	await findGrid(table);

	// Act
	await userEvent.click(within(table).getByRole("button", { name: "Export" }));

	// Assert
	expect(texts(await screen.findAllByRole("menuitem"))).toEqual([
		"Download CSV",
	]);
	await userEvent.click(screen.getByRole("menuitem", { name: "Download CSV" }));
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split("\r\n")).toEqual([
		"carrier,p_nom (MW),marginal_cost,Cost per efficiency",
		"solar,30,1,0.25",
		"gas,20,2,0.75",
		"wind,10,3,0.5",
		"Total,60,6,",
	]);
});

test("a table's total is pinned under its rows, and stays last when a column sorts the other way", async () => {
	// Arrange
	respond = tableAnswer;
	serve([TABLE]);
	await renderWithRouter({ initialLocation: PAGE });
	const grid = await findGrid(await card("p_nom and 2 more by carrier"));

	// Act
	await userEvent.click(
		within(
			within(grid).getByRole("columnheader", { name: /^p_nom/ }),
		).getByText("p_nom (MW)"),
	);

	// Assert
	await waitFor(() =>
		expect(rowLabels(grid)).toEqual(["wind", "gas", "solar", "Total"]),
	);
	const total = within(grid).getByRole("gridcell", { name: "Total" });
	expect(total.closest(".ag-row-pinned")).not.toBeNull();
});

test("a table's column filter narrows its rows and its CSV, and is not saved", async () => {
	// Arrange
	respond = tableAnswer;
	serve([TABLE]);
	await renderWithRouter({ initialLocation: PAGE });
	const table = await card("p_nom and 2 more by carrier");
	const grid = await findGrid(table);

	// Act
	await userEvent.click(
		within(grid).getByTestId(
			gridTestId.headerFilterButton("attribute:Generator.p_nom"),
		),
	);
	await userEvent.type(
		await screen.findByTestId(
			gridTestId.numberFilterInstanceInput({ source: "column-filter" }),
		),
		"20",
	);
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(rowLabels(grid)).toEqual(["gas", "Total"]));
	await exportAs(table, "Download CSV");
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split("\r\n")).toEqual([
		"carrier,p_nom (MW),marginal_cost,Cost per efficiency",
		"gas,20,2,0.75",
		"Total,60,6,",
	]);
	await pastSavePause();
	expect(puts()).toEqual([]);
});

async function tableEditor() {
	await userEvent.click(
		within(await card("p_nom and 2 more by carrier")).getByRole("button", {
			name: /^Customise/,
		}),
	);
	return screen.findByRole("complementary", { name: "Customise" });
}

// Reordering by pointer and by keyboard is checked in a browser: jsdom lays out no rows
// for dnd-kit to find a drop target among.
test("a table's columns are added from the value picker and removed, each with a grip to move it", async () => {
	// Arrange
	respond = tableAnswer;
	serve([TABLE]);
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await tableEditor();
	expect(within(panel).getByText("3 of 6")).toBeVisible();

	// Act
	await userEvent.click(
		within(panel).getByRole("combobox", { name: /Add column/ }),
	);
	const taken = await screen.findByRole("option", { name: /^p_nom/ });

	// Assert
	expect(taken).toHaveAttribute("aria-disabled", "true");
	expect(taken).toHaveTextContent("In the table");
	expect(screen.getByRole("button", { name: /Write a formula/ })).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("option", { name: /^capital_cost/ }));
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	await userEvent.click(
		within(panel).getByRole("button", { name: "Remove marginal_cost" }),
	);
	expect(
		within(panel)
			.getAllByRole("button", { name: /^Move / })
			.map((grip) => grip.getAttribute("aria-label")),
	).toEqual(["Move p_nom", "Move Cost per efficiency", "Move capital_cost"]);

	// Assert
	await pastSavePause();
	expect(savedCard("table")).toMatchObject({
		columns: [
			attribute("Generator.p_nom"),
			RATIO,
			expect.objectContaining({ expression: "Generator.capital_cost" }),
		],
		sort: { column: 0, descending: true },
	});
});

test("a table holding six columns can take no seventh", async () => {
	// Arrange
	respond = tableAnswer;
	serve([
		{
			...TABLE,
			columns: [
				...TABLE.columns,
				attribute("Generator.capital_cost"),
				attribute("Generator.efficiency"),
				attribute("Generator.p_max_pu"),
			],
		},
	]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		within(await card("p_nom and 5 more by carrier")).getByRole("button", {
			name: /^Customise/,
		}),
	);
	const panel = await screen.findByRole("complementary", { name: "Customise" });

	// Assert
	expect(within(panel).getByText("6 of 6")).toBeVisible();
	expect(
		within(panel).getByRole("combobox", { name: /Add column/ }),
	).toBeDisabled();
});

test("a new table is written on Add once it has a column, sorted by its rows, A to Z", async () => {
	// Arrange
	respond = tableAnswer;
	serve([presetCard("installed-capacity")]);
	await renderWithRouter({ initialLocation: PAGE });
	await card("Installed capacity by carrier");
	await openNew("Table");
	const panel = await screen.findByRole("complementary", { name: "Customise" });
	expect(await addTo()).toBeDisabled();

	// Act
	await pickIn(panel, "Component", "Generators");
	await userEvent.click(
		within(panel).getByRole("combobox", { name: /Add column/ }),
	);
	await userEvent.click(await screen.findByRole("option", { name: /^p_nom/ }));
	await userEvent.click(await addTo());

	// Assert
	await card("p_nom by carrier");
	await pastSavePause();
	expect(dashboards.state.dashboards[0]?.cards.at(-1)).toMatchObject({
		kind: "table",
		cols: 6,
		rows: 7,
		title: null,
		component_type: "Generator",
		group_by: "carrier",
		columns: [expect.objectContaining({ expression: "Generator.p_nom" })],
		sort: { column: null, descending: false },
	});
});

test("a table is at least half the grid wide: the Width menu offers nothing narrower", async () => {
	// Arrange
	respond = tableAnswer;
	serve([TABLE]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const menu = await widthMenu("p_nom and 2 more by carrier");

	// Assert
	expect(
		within(menu)
			.getAllByRole("menuitemradio")
			.map((item) => [
				item.textContent,
				item.getAttribute("aria-disabled") === "true",
			]),
	).toEqual([
		["1/4", true],
		["1/3", true],
		["1/2", false],
		["2/3", false],
		["3/4", false],
		["Full", false],
	]);
});

test("a chart over time whose page window holds no values says so, and keeps the window", async () => {
	// Arrange
	current = { ...current, component_counts: { loads: 5 } };
	serve([presetCard("demand")]);
	respond = (body) => ({
		...answer(body),
		series: answer(body).series.map((series) => ({
			...series,
			values: series.values.map(() => null),
		})),
	});

	// Act
	await renderWithRouter({
		initialLocation: filtered([], { offset: 6, length: 12 }),
	});

	// Assert
	const chart = await card("Demand over time");
	expect(await within(chart).findByText("Nothing to chart")).toBeVisible();
	expect(
		windowsSent("Load.p_set").every(
			({ body }) => body.time?.offset === 6 && body.time.limit === 12,
		),
	).toBe(true);
});
