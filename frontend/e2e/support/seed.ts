import type {
	APIRequestContext,
	APIResponse,
	TestInfo,
} from "@playwright/test";
import type {
	ComponentBatch,
	ComponentBatchWrite,
	ComponentOperation,
	Constraint,
	DerivedValue,
	Network,
	NetworkCreate,
	NetworkVersion,
	Project,
	ProjectCreate,
	SeriesPatch,
} from "@tz-ps-conductor/sdk/generated/model";

async function json<T>(response: APIResponse): Promise<T> {
	if (!response.ok()) {
		throw new Error(
			`${response.url()} answered ${response.status()}: ${await response.text()}`,
		);
	}
	return (await response.json()) as T;
}

// testId is "<file hash>-<test hash>"; the test half differs per test and per
// --repeat-each pass, and is the same on every run.
export function uniqueName(testInfo: TestInfo, prefix: string): string {
	return `${prefix} ${testInfo.testId.split("-").at(-1)?.slice(0, 8)}`;
}

const segment = encodeURIComponent;

function networkPath(project: string, network: string) {
	return `/api/projects/${segment(project)}/networks/${segment(network)}`;
}

export async function createProject(
	request: APIRequestContext,
	body: ProjectCreate,
): Promise<Project> {
	return json(await request.post("/api/projects", { data: body }));
}

export async function createNetwork(
	request: APIRequestContext,
	project: string,
	body: NetworkCreate,
): Promise<Network> {
	return json(
		await request.post(`/api/projects/${segment(project)}/networks`, {
			data: body,
		}),
	);
}

export async function writeComponents(
	request: APIRequestContext,
	project: string,
	network: string,
	body: ComponentBatch,
): Promise<ComponentBatchWrite> {
	return json(
		await request.post(`${networkPath(project, network)}/components:batch`, {
			data: body,
		}),
	);
}

export async function patchSeries(
	request: APIRequestContext,
	project: string,
	network: string,
	body: SeriesPatch,
): Promise<NetworkVersion> {
	return json(
		await request.patch(`${networkPath(project, network)}/series`, {
			data: body,
		}),
	);
}

async function putList(
	request: APIRequestContext,
	project: string,
	network: string,
	path: "constraints" | "derived-values",
	body: { constraints: Constraint[] } | { derived_values: DerivedValue[] },
): Promise<NetworkVersion> {
	const { version_id: version } = await json<Network>(
		await request.get(networkPath(project, network)),
	);
	return json(
		await request.put(`${networkPath(project, network)}/${path}`, {
			data: body,
			headers: { "If-Match": `"${version}"` },
		}),
	);
}

export function writeConstraints(
	request: APIRequestContext,
	project: string,
	network: string,
	constraints: Constraint[],
) {
	return putList(request, project, network, "constraints", { constraints });
}

export function writeDerivedValues(
	request: APIRequestContext,
	project: string,
	network: string,
	derivedValues: DerivedValue[],
) {
	return putList(request, project, network, "derived-values", {
		derived_values: derivedValues,
	});
}

export function hourlyTimesteps(start: string, count: number): string[] {
	const first = Date.parse(`${start}Z`);
	return Array.from({ length: count }, (_, hour) =>
		new Date(first + hour * 3_600_000).toISOString().slice(0, 16),
	);
}

const create = (
	type: string,
	name: string,
	body: Record<string, unknown> = {},
): ComponentOperation => ({ op: "create", type, name, body });

const CARRIERS = [
	"AC",
	"DC",
	"gas",
	"wind",
	"solar",
	"hydro",
	"nuclear",
	"coal",
];

// Values a test may assert on are set; the rest are left at the framework's
// defaults so the grid shows both kinds.
const IBERIA_COMPONENTS: ComponentOperation[] = [
	...CARRIERS.map((carrier) => create("carriers", carrier)),
	create("buses", "ES", { v_nom: 400, carrier: "AC" }),
	create("buses", "PT", { v_nom: 400, carrier: "AC" }),
	create("buses", "FR", { v_nom: 400, carrier: "AC" }),
	create("generators", "es-wind", {
		bus: "ES",
		carrier: "wind",
		p_nom: 30_000,
		marginal_cost: 0,
	}),
	create("generators", "es-solar", {
		bus: "ES",
		carrier: "solar",
		p_nom: 25_000,
	}),
	create("generators", "es-gas", {
		bus: "ES",
		carrier: "gas",
		p_nom: 26_000,
		marginal_cost: 70,
	}),
	create("generators", "es-nuclear", {
		bus: "ES",
		carrier: "nuclear",
		p_nom: 7_100,
		marginal_cost: 10,
	}),
	create("generators", "es-hydro", { bus: "ES", carrier: "hydro" }),
	create("generators", "es-coal", { bus: "ES", carrier: "coal" }),
	create("generators", "pt-wind", {
		bus: "PT",
		carrier: "wind",
		p_nom: 5_600,
	}),
	create("generators", "pt-solar", { bus: "PT", carrier: "solar" }),
	create("generators", "pt-hydro", {
		bus: "PT",
		carrier: "hydro",
		p_nom: 7_200,
	}),
	create("generators", "pt-gas", { bus: "PT", carrier: "gas" }),
	create("generators", "fr-nuclear", {
		bus: "FR",
		carrier: "nuclear",
		p_nom: 61_000,
		marginal_cost: 12,
	}),
	create("generators", "fr-gas", { bus: "FR", carrier: "gas" }),
	create("loads", "es-load", { bus: "ES", p_set: 30_000 }),
	create("loads", "pt-load", { bus: "PT", p_set: 6_000 }),
	create("loads", "fr-load", { bus: "FR" }),
	create("lines", "es-pt", {
		bus0: "ES",
		bus1: "PT",
		x: 0.1,
		r: 0.01,
		s_nom: 3_000,
	}),
	create("links", "es-fr", {
		bus0: "ES",
		bus1: "FR",
		bus2: "PT",
		carrier: "DC",
		p_nom: 2_800,
	}),
];

const WIND_PROFILE = Array.from(
	{ length: 24 },
	(_, hour) =>
		Math.round((0.55 + 0.35 * Math.cos((hour / 24) * 2 * Math.PI)) * 100) / 100,
);

export interface SeededNetwork {
	project: string;
	network: string;
}

/** A project and a PyPSA network, with 24 hourly timesteps and one wind series, the same on every run but for its names. */
export async function iberia(
	request: APIRequestContext,
	names: SeededNetwork,
): Promise<SeededNetwork> {
	await createProject(request, {
		name: names.project,
		description: "Spain, Portugal and France.",
	});
	await createNetwork(request, names.project, {
		name: names.network,
		framework: "PyPSA",
		timesteps: hourlyTimesteps("2030-01-01T00:00", 24),
		description: "A day of hourly dispatch.",
	});
	await writeComponents(request, names.project, names.network, {
		operations: IBERIA_COMPONENTS,
		title: "Seed the Iberian network",
	});
	await patchSeries(request, names.project, names.network, {
		generators: { p_max_pu: { "es-wind": WIND_PROFILE } },
	});
	return names;
}

// The network of the proving notebook of milestone 1: 30 MW of gas for a load that peaks
// at 100 MW in hour 18, so with 20 MW more a pass the solve is feasible in pass 5.
const SHORT_OF_SUPPLY_COMPONENTS: ComponentOperation[] = [
	create("buses", "bus"),
	create("loads", "demand", { bus: "bus" }),
	create("generators", "gas", { bus: "bus", p_nom: 30, marginal_cost: 50 }),
];

const DEMAND_MW = Array.from({ length: 24 }, (_, hour) =>
	hour === 18 ? 100 : 60,
);

export async function shortOfSupply(
	request: APIRequestContext,
	names: SeededNetwork,
): Promise<SeededNetwork> {
	await createProject(request, { name: names.project });
	await createNetwork(request, names.project, {
		name: names.network,
		framework: "PyPSA",
		timesteps: hourlyTimesteps("2030-01-01T00:00", 24),
	});
	await writeComponents(request, names.project, names.network, {
		operations: SHORT_OF_SUPPLY_COMPONENTS,
		title: "Seed a network short of supply",
	});
	await patchSeries(request, names.project, names.network, {
		loads: { p_set: { demand: DEMAND_MW } },
	});
	return names;
}
