import { readFileSync } from "node:fs";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { NetworkSeriesIndexSeries } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndexSeries";
import type { NetworkSeriesWrite } from "@tz-ps-conductor/sdk/generated/model/networkSeriesWrite";
import type { SeriesCsvSelection } from "@tz-ps-conductor/sdk/generated/model/seriesCsvSelection";
import type { SeriesPatch } from "@tz-ps-conductor/sdk/generated/model/seriesPatch";
import type { SeriesRef } from "@tz-ps-conductor/sdk/generated/model/seriesRef";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
} from "./fixtures";
import { renderComponentGrid } from "./networks";
import { screen, userEvent, within } from "./render";
import { server } from "./server";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			description: "Maximum output per snapshot, per unit of p_nom.",
			unit: "per unit",
			default: 1,
			series_support: "optional",
		}),
		field("p_set", {
			display_name: "P Set",
			unit: "MW",
			series_support: "optional",
		}),
		field("p", {
			display_name: "P",
			unit: "MW",
			is_output: true,
			series_support: "optional",
		}),
	],
});

const GENERATORS = [
	component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
	component("Generator", "ES1-ccgt", { bus: "ES1", p_set: 300 }),
];

export const LABELS = [
	"2030-01-01T00:00",
	"2030-01-01T01:00",
	"2030-01-01T02:00",
];

export function arrangeSeries({
	series = { generators: { p_max_pu: { "ES1-solar": 3 } } },
	timesteps = LABELS,
	version = "v-7",
}: {
	series?: NetworkSeriesIndexSeries;
	timesteps?: string[];
	version?: string | null;
} = {}) {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: version,
		timesteps,
		component_counts: { generators: GENERATORS.length },
	});
	const reads = { index: 0 };
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(componentPage(GENERATORS)),
		getGetNetworkSeriesIndexMockHandler(() => {
			reads.index += 1;
			return { version_id: "v-7", series };
		}),
	);
	localStorage.setItem(
		"conductor.columns.PyPSA/generators",
		JSON.stringify(["bus", "p_nom", "p_max_pu", "p_set"]),
	);
	return reads;
}

export interface SeriesRead {
	offset: string | null;
	limit: string | null;
	version: string | null;
	components?: string[];
}

export function serveSeries(
	values: ExtendedFloat[],
	labels: readonly string[],
	version = "v-7",
) {
	const reads: SeriesRead[] = [];
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			({ request }) => {
				const query = new URL(request.url).searchParams;
				reads.push({
					offset: query.get("offset"),
					limit: query.get("limit"),
					version: query.get("version"),
				});
				const offset = Number(query.get("offset") ?? 0);
				const limit = Number(query.get("limit") ?? values.length);
				return HttpResponse.json({
					version_id: version,
					timesteps: labels.slice(offset, offset + limit),
					values: values.slice(offset, offset + limit),
				});
			},
		),
	);
	return reads;
}

export async function openSheet(name: string) {
	await renderComponentGrid();
	const button = await within(
		await screen.findByTestId(gridTestId.cell(...cellOf(name))),
	).findByRole("button", { name });
	await userEvent.click(button);
	return within(await screen.findByRole("dialog"));
}

function cellOf(name: string): [string, string] {
	const [, attribute, row] =
		/(?:Open the|Add series for) (\S+) (?:series )?of (\S+)/.exec(name) ?? [];
	return [row ?? "", attribute ?? ""];
}

export function stat(sheet: ReturnType<typeof within>, label: string) {
	return sheet.getByText(label, { selector: "dt" }).nextElementSibling;
}

// Answers `GET …/series` for the generators' p_max_pu, windowed as the API does.
export function serveTypeSeries(
	series: Record<string, ExtendedFloat[]>,
	labels: readonly string[] = LABELS,
	version = "v-7",
) {
	const reads: SeriesRead[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			const query = new URL(request.url).searchParams;
			reads.push({
				offset: query.get("offset"),
				limit: query.get("limit"),
				version: query.get("version"),
				components: query.getAll("component"),
			});
			const only = query.getAll("component");
			const offset = Number(query.get("offset") ?? 0);
			const end = offset + Number(query.get("limit") ?? labels.length);
			return HttpResponse.json({
				version_id: version,
				timesteps: labels.slice(offset, end),
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							Object.entries(series)
								.filter(([name]) => only.length === 0 || only.includes(name))
								.map(([name, values]) => [name, values.slice(offset, end)]),
						),
					},
				},
			});
		}),
	);
	return reads;
}

export interface Patch {
	ifMatch: string | null;
	title: string | null;
	description: string | null;
	body: unknown;
}

// Every series a patch names, as the server lists it under `changed` or `unchanged`.
export function seriesRefs(body: unknown): SeriesRef[] {
	return Object.entries(body as SeriesPatch).flatMap(([type, attributes]) =>
		Object.entries(attributes).flatMap(([attribute, components]) =>
			Object.keys(components).map((component) => ({
				type,
				attribute,
				component,
			})),
		),
	);
}

// Unless `answer` answers, the server takes every series in the patch as changed.
export function capturePatches(
	answer?: (patch: Patch) => Response | undefined,
) {
	const patches: Patch[] = [];
	server.use(
		http.patch(
			"*/projects/:project/networks/:name/series",
			async ({ request }) => {
				const query = new URL(request.url).searchParams;
				const patch = {
					ifMatch: request.headers.get("If-Match"),
					title: query.get("title"),
					description: query.get("description"),
					body: await request.json(),
				};
				patches.push(patch);
				const written: NetworkSeriesWrite = {
					version_id: "v-10",
					version_number: 10,
					title: query.get("title") ?? "update series",
					created_at: "2026-10-11T09:00:00Z",
					parent_version_id: "v-7",
					authoring_run_id: null,
					restored_from: null,
					copied_from: null,
					created: true,
					changed: seriesRefs(patch.body),
					unchanged: [],
				};
				return answer?.(patch) ?? HttpResponse.json(written);
			},
		),
	);
	return patches;
}

// The server's answer when nothing in the patch changed: the version it was sent at.
export function answerUnchanged(version = "v-7") {
	return (patch: Patch) =>
		HttpResponse.json<NetworkSeriesWrite>({
			version_id: version,
			version_number: 7,
			title: "update series",
			created_at: "2026-10-11T08:00:00Z",
			created: false,
			changed: [],
			unchanged: seriesRefs(patch.body),
		});
}

export interface WideSeriesFixture {
	type: string;
	attribute: string;
	unit: string;
	timesteps: string[];
	components: string[];
	series: Record<string, ExtendedFloat[]>;
	csv: string;
}

// The backend checks its series CSV against the same file, so the server's CSV and
// `writeWideCsv`'s stay byte for byte the same.
// Vitest runs from frontend/, and Vite serves nothing outside it.
export const WIDE_SERIES: WideSeriesFixture = JSON.parse(
	readFileSync("../contracts/fixtures/wide-series.json", "utf8"),
);

export interface SeriesCsvRequest {
	body: SeriesCsvSelection;
}

// Answers `POST …/series:csv` with `answer`'s text as the CSV, or with its response.
export function serveSeriesCsv(
	answer: (request: SeriesCsvRequest) => string | Response,
) {
	const requests: SeriesCsvRequest[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks/:name/series\\:csv",
			async ({ request }) => {
				const sent = { body: (await request.json()) as SeriesCsvSelection };
				requests.push(sent);
				const answered = answer(sent);
				return typeof answered === "string"
					? new HttpResponse(answered, {
							headers: { "Content-Type": "text/csv" },
						})
					: answered;
			},
		),
	);
	return requests;
}

// Node's multipart parser fails on a file part under jsdom, so a handler reads the
// body as text and splits it here.
export function formParts(body: string) {
	const parts: Record<
		string,
		{
			filename: string | undefined;
			contentType: string | undefined;
			text: string;
		}
	> = {};
	const part =
		/Content-Disposition: form-data; name="([^"]+)"(?:; filename="([^"]*)")?\r\n(?:Content-Type: ([^\r\n]+)\r\n)?\r\n([\s\S]*?)\r\n--/gi;
	for (const match of body.matchAll(part)) {
		parts[match[1] as string] = {
			filename: match[2],
			contentType: match[3],
			text: match[4] as string,
		};
	}
	return parts;
}

export interface Batch {
	ifMatch: string | null;
	form: boolean;
	batch: unknown;
	series: unknown;
}

// A `components:batch` as JSON or as a form of `batch` and `series`. Unless `answer`
// answers, the server saves it as v-9.
export function captureBatches(
	answer?: (batch: Batch) => Response | undefined,
) {
	const batches: Batch[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks/:name/components\\:batch",
			async ({ request }) => {
				const ifMatch = request.headers.get("If-Match");
				const form =
					request.headers.get("Content-Type")?.startsWith("multipart/") ??
					false;
				let sent: Batch;
				if (form) {
					const parts = formParts(await request.text());
					sent = {
						ifMatch,
						form,
						batch: JSON.parse(parts.batch?.text ?? ""),
						series:
							parts.series === undefined
								? undefined
								: JSON.parse(parts.series.text),
					};
				} else {
					sent = {
						ifMatch,
						form,
						batch: await request.json(),
						series: undefined,
					};
				}
				batches.push(sent);
				return (
					answer?.(sent) ??
					HttpResponse.json({
						version_id: "v-9",
						components: [],
						warnings: [],
						removed: [],
					})
				);
			},
		),
	);
	return batches;
}
