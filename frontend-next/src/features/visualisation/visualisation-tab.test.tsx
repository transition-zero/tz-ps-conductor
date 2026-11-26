import { focusManager } from "@tanstack/react-query";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	Capabilities,
	ComponentBody,
	GroupedValues,
	Network,
	TypeGlyph,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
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
import { HOURS, setDate, stubPlotRect } from "@/components/chart/testing";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import {
	updateChart,
	useChartLists,
} from "@/features/visualisation/use-chart-lists";
import type { ChartSettings } from "@/features/visualisation/utils";
import {
	act,
	cleanup,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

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
		expression: body.expression,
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

async function pickUp(title: string) {
	const handle = within(await card(title)).getByRole("button", {
		name: `Drag ${title}`,
	});
	// dnd-kit sets up its live region a frame after the cards mount.
	await waitFor(() => expect(handle).toHaveAttribute("aria-describedby"));
	act(() => handle.focus());
	await userEvent.keyboard(" ");
}

// dnd-kit writes an announcement on the animation frame after the drag event.
async function announced(text: string) {
	await waitFor(async () => {
		await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
		expect(
			document.querySelector('[id^="dnd-kit-announcement"]'),
		).toHaveTextContent(text);
	});
}

function sent(expression: string) {
	return bodies.filter(({ body }) => body.expression === expression);
}

function titles() {
	return screen
		.getAllByRole("heading", { level: 2 })
		.map((heading) => heading.textContent);
}

function card(title: string) {
	return screen.findByRole("region", { name: title });
}

beforeEach(() => {
	useChartLists.setState(useChartLists.getInitialState(), true);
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
				if (target.matches('[data-slot="chart-card-body"]'))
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
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			const version = new URL(request.url).searchParams.get("version");
			bodies.push({ body, version });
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
	await delay(50);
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

test("a result card starts afresh when the version's results run changes", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	respond = async (body) => {
		if (current.results_run_id === "run-2") await new Promise(() => {});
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
							values: Array.from({ length: 12 }, (_, index) => `c${index}`),
							total: 489,
							has_other: true,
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
	await within(chart).findByText("Sum of p_nom by bus, coloured by carrier");
	expect(sent("Generator.p_nom").map(({ body }) => body)).toContainEqual({
		expression: "Generator.p_nom",
		group_by: ["bus", "carrier"],
		aggregate: "sum",
		limits: { bus: { count: 20 }, carrier: { count: 12, other: true } },
		split_by_sign: true,
	});
	expect(
		within(chart).getByText("Top 20 of 585 bus groups, by p_nom"),
	).toBeTruthy();
	expect(within(chart).getByText("Largest 12 of 489 by carrier")).toBeTruthy();
	expect(within(chart).getByText("Generators")).toBeTruthy();
	expect(within(chart).getByText("1,423")).toBeTruthy();
	expect(within(chart).getByText("Other")).toBeTruthy();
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
			limits: { carrier: { count: 12, other: true } },
			split_by_sign: false,
		},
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
	expect(
		within(large).getByText("Narrow the formula with a selection."),
	).toBeTruthy();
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
	cardWidth = 40;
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
	expect(sent("Bus.marginal_price").map(({ body }) => body.time)).toEqual([
		{ offset: 0, limit: 48, bucket_starts: [0, 24] },
	]);
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T02:00");
	act(() => vi.advanceTimersByTime(349));
	await settle();

	// Assert
	expect(sent("Bus.marginal_price")).toHaveLength(1);
	act(() => vi.advanceTimersByTime(1));
	await settle();
	expect(sent("Bus.marginal_price")).toHaveLength(2);
	act(() => vi.advanceTimersByTime(1000));
	await settle();
	expect(sent("Bus.marginal_price")).toHaveLength(2);
	expect(sent("Bus.marginal_price")[1]?.body.time).toEqual({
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
	cardWidth = 40;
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
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T02:00");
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
	expect(sent("Bus.marginal_price").map(({ body }) => body.time)).toEqual([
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
	cardWidth = 40;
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
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T02:00");
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(2));
	setDate("To", "2011-01-02T09:00");
	setDate("From", "2011-01-02T00:00");
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(3));

	// Act
	setDate("From", "2011-01-01T04:00");
	setDate("To", "2011-01-01T09:00");

	// Assert
	await waitFor(() =>
		expect(sent("Bus.marginal_price").map(({ body }) => body.time)).toEqual([
			{ offset: 0, limit: 48, bucket_starts: [0, 24] },
			{ offset: 2, limit: 10 },
			{ offset: 24, limit: 10 },
			{ offset: 4, limit: 6 },
		]),
	);
	await act(async () => release());
});

test("a caption names the resolution of the answer drawn, not of one still on its way", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	cardWidth = 40;
	let release = () => {};
	respond = async (body) => {
		if (body.time?.bucket_starts === undefined)
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Nodal prices over time by bus");
	const daily = "Average of marginal_price, daily, coloured by component";
	await within(chart).findByText(daily);

	// Act
	act(() => {
		for (const { callback, target } of resizers)
			if (target.matches('[data-slot="chart-card-body"]'))
				callback(
					[{ target, contentRect: { width: 600 } } as ResizeObserverEntry],
					{} as ResizeObserver,
				);
	});

	// Assert
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(2));
	expect(within(chart).getByText(daily)).toBeTruthy();
	await act(async () => release());
	await within(chart).findByText(
		"Average of marginal_price, as modelled, coloured by component",
	);
});

test("a window beyond the slice held draws from the whole period while its own answer is asked for", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	cardWidth = 40;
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
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T02:00");
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(2));
	await within(chart).findByText(
		"Average of marginal_price, as modelled, coloured by component",
	);

	// Act
	setDate("To", "2011-01-02T09:00");
	setDate("From", "2011-01-02T00:00");
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(3));
	await userEvent.keyboard("{Escape}");
	act(() =>
		within(chart)
			.getByRole("img", { name: "Nodal prices over time by bus" })
			.focus(),
	);

	// Assert
	const readout = chart.querySelector('[data-slot="chart-readout"]');
	expect(readout).toHaveTextContent("2011-01-02");
	expect(readout).not.toHaveTextContent("2011-01-01");
	await act(async () => release());
});

test("a resize keeps the whole period's answer until the new one lands, so a pan past the slice still draws from it", async () => {
	// Arrange
	current = {
		...current,
		results_run_id: "run-1",
		component_counts: { buses: 585 },
	};
	cardWidth = 40;
	const held: (() => void)[] = [];
	respond = async (body) => {
		const whole = body.time?.offset === 0 && !body.time.bucket_starts;
		if (whole || body.time?.offset === 24)
			await new Promise<void>((resolve) => held.push(resolve));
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
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T02:00");
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(2));
	await within(chart).findByText(
		"Average of marginal_price, as modelled, coloured by component",
	);
	act(() => {
		for (const { callback, target } of resizers)
			if (target.matches('[data-slot="chart-card-body"]'))
				callback(
					[{ target, contentRect: { width: 600 } } as ResizeObserverEntry],
					{} as ResizeObserver,
				);
	});
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(3));

	// Act
	setDate("To", "2011-01-02T09:00");
	setDate("From", "2011-01-02T00:00");
	await waitFor(() => expect(sent("Bus.marginal_price")).toHaveLength(4));
	await userEvent.keyboard("{Escape}");
	act(() =>
		within(chart)
			.getByRole("img", { name: "Nodal prices over time by bus" })
			.focus(),
	);

	// Assert
	const readout = chart.querySelector('[data-slot="chart-readout"]');
	expect(readout).toHaveTextContent("2011-01-02");
	expect(readout).not.toHaveTextContent("2011-01-01");
	await act(async () => {
		for (const release of held) release();
	});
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
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T02:00");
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

test("Add chart appends a blank full-width card, scrolls to it and asks for nothing", async () => {
	// Arrange
	const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
	onTestFinished(() => scrolled.mockRestore());
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add chart" }));

	// Assert
	expect(titles().at(-1)).toBe("New chart");
	const added = await card("New chart");
	expect(within(added).getByText("Set up this chart")).toBeVisible();
	expect(scrolled.mock.contexts.at(-1)).toBe(added.parentElement);
	expect(
		within(await cardMenu("New chart")).getByRole("menuitem", {
			name: "Half width",
		}),
	).toBeVisible();
	await settle();
	expect(sent("")).toEqual([]);
});

test("a new card opens Customise and scrolls once, not again when it remounts on a new version", async () => {
	// Arrange
	const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
	onTestFinished(() => scrolled.mockRestore());
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	await userEvent.click(screen.getByRole("button", { name: "Add chart" }));
	await screen.findByRole("dialog", { name: "Customise" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

	// Act
	current = { ...current, version_id: "v8" };
	await act(() => queryClient.invalidateQueries());
	await waitFor(() =>
		expect(
			document.querySelector('[data-chart-id="installed-capacity"]'),
		).not.toBe(null),
	);
	await settle();

	// Assert
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(scrolled).toHaveBeenCalledTimes(1);
});

test("Add chart opens Customise on Component, and the blank card's Customise opens it again", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add chart" }));

	// Assert
	const popover = await screen.findByRole("dialog", { name: "Customise" });
	expect(within(popover).getByLabelText("Component")).toBeVisible();
	expect(within(popover).queryByLabelText("X axis")).toBeNull();
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	const added = await card("New chart");
	await userEvent.click(
		within(added)
			.getAllByRole("button", { name: "Customise" })
			.at(-1) as HTMLElement,
	);
	expect(
		await screen.findByRole("dialog", { name: "Customise" }),
	).toBeVisible();
});

test("Reset to preset is in the menu of a changed default only, and a duplicate is not one", async () => {
	// Arrange
	updateChart(
		{ project: "gb", name: "zonal", framework: "pypsa" },
		"installed-capacity",
		{ aggregate: "mean" },
	);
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

test("Duplicate, Move up, Move down and Half width change the list, and the change survives a reload", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	await choose("Capacity by bus, coloured by carrier", "Duplicate");
	await choose("Marginal cost by carrier", "Move up");
	await choose("Installed capacity by carrier", "Move down");
	await choose("Capital cost by carrier", "Full width");
	const saved = localStorage.getItem("conductor:chart-lists");
	cleanup();
	act(() => useChartLists.setState(useChartLists.getInitialState(), true));
	localStorage.setItem("conductor:chart-lists", saved ?? "");
	await act(() => useChartLists.persist.rehydrate());
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	expect(titles()).toEqual([
		"Capacity by bus, coloured by carrier",
		"Installed capacity by carrier",
		"p_nom by bus, coloured by carrier",
		"Marginal cost by carrier",
		"Availability over time by carrier",
		"Capital cost by carrier",
	]);
	expect(
		within(await cardMenu("Capital cost by carrier")).getByRole("menuitem", {
			name: "Half width",
		}),
	).toBeVisible();
});

test("Move up is off on the first card and Move down on the last", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });

	// Act
	const first = await cardMenu("Installed capacity by carrier");

	// Assert
	expect(
		within(first).getByRole("menuitem", { name: "Move up" }),
	).toHaveAttribute("aria-disabled", "true");
	await userEvent.keyboard("{Escape}");
	expect(
		within(await cardMenu("Capital cost by carrier")).getByRole("menuitem", {
			name: "Move down",
		}),
	).toHaveAttribute("aria-disabled", "true");
});

test("Remove acts at once, and an empty list offers Restore default charts", async () => {
	// Arrange
	current = { ...current, component_counts: { loads: 5 } };
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Demand over time" });

	// Act
	await choose("Demand over time", "Remove");

	// Assert
	expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add chart" })).toHaveFocus(),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Restore default charts" }),
	);
	expect(titles()).toEqual(["Demand over time"]);
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Demand over time actions" }),
		).toHaveFocus(),
	);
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

test("Restore default charts keeps a saved card the version hides", async () => {
	// Arrange
	useChartLists.setState({
		lists: {
			gb: {
				zonal: [
					{ ...(DEFAULT_CHARTS[0] as ChartSettings), id: "mine", preset: null },
				],
			},
		},
	});
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore default charts" }),
	);
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	cleanup();
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
	};
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Dispatch over time by carrier" });
	expect(titles()).toContain("p over time, coloured by carrier");
});

test("a network with no default charts offers Add chart and no Restore", async () => {
	// Arrange
	current = { ...current, framework: "calliope" };

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Add chart" }),
	).toBeVisible();
	expect(
		screen.queryByRole("button", { name: "Restore default charts" }),
	).toBeNull();
});

test("Restore is not offered while the list holds every default", async () => {
	// Arrange
	current = { ...current, component_counts: {} };

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Add chart" }),
	).toBeVisible();
	expect(
		screen.queryByRole("button", { name: "Restore default charts" }),
	).toBeNull();
});

test("two half-width cards share a row only where the list itself is wide enough", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });
	const half = await card("Installed capacity by carrier");
	const full = await card("Availability over time by carrier");

	// Assert
	const grid = half.parentElement?.parentElement;
	expect(grid).toHaveClass("@3xl:grid-cols-2");
	expect(grid?.parentElement).toHaveClass("@container");
	expect(half.parentElement).not.toHaveClass("@3xl:col-span-2");
	expect(full.parentElement).toHaveClass("@3xl:col-span-2");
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
	expect(
		within(await cardMenu("Installed capacity by carrier")).getByRole(
			"menuitem",
			{ name: "Move up" },
		),
	).not.toHaveAttribute("aria-disabled");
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

test("a drag after Add chart and after Remove announces the list as it is then", async () => {
	// Arrange
	stubDrag();
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { name: "Capital cost by carrier" });
	await userEvent.click(screen.getByRole("button", { name: "Add chart" }));
	await screen.findByRole("dialog", { name: "Customise" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

	// Act
	await pickUp("New chart");
	await announced("Picked up New chart, at position 6 of 6.");
	await userEvent.keyboard("{Escape}");
	await choose("Capital cost by carrier", "Remove");
	await choose("New chart", "Remove");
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
