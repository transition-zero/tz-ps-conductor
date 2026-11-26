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
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HOURS, setDate, stubPlotRect } from "@/components/chart/testing";
import type { ChartSettings } from "@/features/visualisation/utils";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const added = vi.hoisted(() => ({ charts: [] as ChartSettings[] }));
vi.mock(
	import("@/features/visualisation/constants"),
	async (importOriginal) => {
		const original = await importOriginal();
		return {
			...original,
			get DEFAULT_CHARTS() {
				return [...original.DEFAULT_CHARTS, ...added.charts];
			},
		};
	},
);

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
	added.charts = [];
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
			bodies.push({
				body,
				version: new URL(request.url).searchParams.get("version"),
			});
			return respond(body);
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
	expect(within(chart).getByText("Largest 20 of 585 by bus")).toBeTruthy();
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

	// Act
	act(() => {
		focusManager.setFocused(false);
		focusManager.setFocused(true);
	});
	await delay(50);

	// Assert
	expect(bodies).toHaveLength(5);
	act(() => focusManager.setFocused(undefined));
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
	expect(large).toHaveTextContent(
		"This formula reads 23.2 million values. Narrow the formula with a selection.",
	);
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
	await waitFor(() =>
		expect(sent("Generator.p_nom").length).toBeGreaterThan(0),
	);
	expect(new Set(bodies.map(({ version }) => version))).toEqual(
		new Set(["v6"]),
	);
});

const PER_BUS: ChartSettings = {
	id: "per-bus",
	title: { id: "Capacity by carrier, per bus" },
	result: false,
	componentType: "Generator",
	value: { name: "p_nom", expression: "Generator.p_nom", unit: null },
	x: "carrier",
	colour: null,
	facet: "bus",
	aggregate: "sum",
	resolution: "automatic",
	type: "column",
	width: "full",
};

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
	const table = await within(chart).findByRole("table");
	expect(tableRequests().map(({ body }) => body)).toEqual([
		{
			expression: "Generator.p_nom",
			group_by: ["bus", "carrier"],
			aggregate: "sum",
			limits: { carrier: { count: 12, other: true } },
			split_by_sign: true,
		},
	]);
	expect(texts(within(table).getAllByRole("columnheader"))).toEqual([
		"bus",
		"c0 MW",
		"c1 MW",
	]);
	const rows = within(table).getAllByRole("row");
	expect(rows).toHaveLength(22);
	expect(texts(within(rows[21] as HTMLElement).getAllByRole("cell"))).toEqual([
		"21",
		"100",
	]);
	expect(rows[21]).toHaveTextContent("bus 20");
	const button = within(chart).getByRole("button", { name: "Show data" });
	expect(button).toHaveAttribute("aria-expanded", "true");
	expect(
		document.getElementById(button.getAttribute("aria-controls") ?? ""),
	).toContainElement(table);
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
	await within(chart).findByText("Too much data");
	expect(chart).toHaveTextContent("This formula reads 23.2 million values.");
	expect(
		within(chart).getByRole("img", {
			name: "Capacity by bus, coloured by carrier",
		}),
	).toBeTruthy();
});

test("a faceted chart's table leads with the facet, lists the panels the chart left out, and one column of the value when nothing colours it", async () => {
	// Arrange
	added.charts = [PER_BUS];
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
	const chart = await card("Capacity by carrier, per bus");

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);

	// Assert
	const table = await within(chart).findByRole("table");
	expect(texts(within(table).getAllByRole("columnheader"))).toEqual([
		"bus",
		"carrier",
		"Sum p_nom MW",
	]);
	const rows = within(table).getAllByRole("row");
	expect(rows).toHaveLength(14);
	expect(rows[13]).toHaveTextContent("bus 12carrier a13");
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
	const table = await within(chart).findByRole("table");
	expect(within(table).getAllByRole("columnheader")[0]).toHaveTextContent(
		"Time",
	);
	expect(texts(within(table).getAllByRole("rowheader"))).toEqual(LABELS);
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);

	// Act
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T02:00");

	// Assert
	await waitFor(() =>
		expect(texts(within(table).getAllByRole("rowheader"))).toEqual(
			LABELS.slice(2, 12),
		),
	);
	expect(sent("Bus.marginal_price")).toHaveLength(1);
});

test("Full view shows the type and title, and Esc exits to its button", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	const button = within(chart).getByRole("button", { name: "Full view" });

	// Act
	await userEvent.click(button);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Generators · Installed capacity by carrier",
	});
	await within(dialog).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect(
		within(dialog).getByRole("button", { name: "Exit full view" }),
	).toBeTruthy();
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(document.activeElement).toBe(button);
});

test("a faceted chart in full view asks for up to 40 panels", async () => {
	// Arrange
	added.charts = [PER_BUS];
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by carrier, per bus");
	await within(chart).findByRole("img", {
		name: "Capacity by carrier, per bus: bus a",
	});

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Full view" }),
	);

	// Assert
	await screen.findByRole("dialog");
	await waitFor(() =>
		expect(
			sent("Generator.p_nom").map(({ body }) => body.limits),
		).toContainEqual({ carrier: { count: 20 }, bus: { count: 40 } }),
	);
	expect(sent("Generator.p_nom").map(({ body }) => body.limits)).toContainEqual(
		{ carrier: { count: 20 }, bus: { count: 12 } },
	);
});

test("the table and full view have no accessibility violations", async () => {
	// Arrange
	const { container } = await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show data" }),
	);
	await within(chart).findByRole("table");
	expect((await axe.run(container)).violations).toEqual([]);

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Full view" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog");
	await within(dialog).findByRole("img", {
		name: "Installed capacity by carrier",
	});
	expect((await axe.run(dialog)).violations).toEqual([]);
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
