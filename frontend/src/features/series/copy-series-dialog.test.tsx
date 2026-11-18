import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { NetworkSeriesIndexSeries } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndexSeries";
import {
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { network, networkPage } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { screen, userEvent, waitFor, within } from "#/test/render";
import {
	arrangeSeries,
	LABELS,
	openSheet,
	serveSeries,
	stat,
} from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const PROJECT = "Iberia 2035";
const BASE = network(PROJECT, "iberia-base", {
	version_id: "v-7",
	timesteps: LABELS,
});
const HIGH_RE = network(PROJECT, "iberia-high-re", { timesteps: LABELS });
const ONE_STEP = network(PROJECT, "iberia-one-step", {
	timesteps: ["2030-01-01T00:00"],
});
const HALF_HOURLY_2040 = [
	"2040-01-01T00:00",
	"2040-01-01T00:30",
	"2040-01-01T01:00",
	"2040-01-01T01:30",
	"2040-01-01T02:00",
	"2040-01-01T02:30",
];
const LATER = network(PROJECT, "iberia-2040", {
	timesteps: HALF_HOURLY_2040,
});
const OTHER_FORM = network(PROJECT, "iberia-other-form", {
	timesteps: LABELS.map((label) => `${label.replace("T", " ")}:00`),
});
const REORDERED = network(PROJECT, "iberia-reordered", {
	timesteps: ["2030-01-01T00:00", "2030-01-01T02:00", "2030-01-01T01:00"],
});

function arrange(
	series: Record<string, NetworkSeriesIndexSeries>,
	timesteps: string[] = LABELS,
) {
	arrangeSeries({ timesteps });
	serveSeries([0.5, 0.6, 0.7], timesteps);
	server.use(
		getListNetworksMockHandler(
			networkPage([HIGH_RE, LATER, BASE, ONE_STEP, OTHER_FORM, REORDERED]),
		),
		getGetNetworkSeriesIndexMockHandler(({ params }) => ({
			version_id: `${String(params.name)}-v1`,
			series: series[String(params.name)] ?? {},
		})),
	);
}

function serveSource(
	name: string,
	attribute: string,
	component: string,
	values: ExtendedFloat[],
	version = `${name}-v3`,
	timesteps: string[] = LABELS,
) {
	server.use(
		http.get(
			`*/projects/:project/networks/${name}/series/generators/${attribute}/${component}`,
			() => HttpResponse.json({ version_id: version, timesteps, values }),
		),
	);
}

interface Write {
	component: string;
	ifMatch: string | null;
	title: string | null;
	description: string | null;
	body: unknown;
}

function captureWrites(answer?: () => Response | undefined) {
	const writes: Write[] = [];
	server.use(
		http.put(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/:component",
			async ({ request, params }) => {
				const query = new URL(request.url).searchParams;
				writes.push({
					component: String(params.component),
					ifMatch: request.headers.get("If-Match"),
					title: query.get("title"),
					description: query.get("description"),
					body: await request.json(),
				});
				return (
					answer?.() ??
					HttpResponse.json({
						version_id: "v-10",
						version_number: 10,
						title: query.get("title") ?? "update series",
						created_at: "2026-10-11T09:00:00Z",
						parent_version_id: "v-7",
						authoring_run_id: null,
						restored_from: null,
						copied_from: null,
						created: true,
						changed: [],
						unchanged: [],
					})
				);
			},
		),
	);
	return writes;
}

async function openCopy() {
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	await userEvent.click(
		sheet.getByRole("button", { name: "Copy from another series" }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
}

async function choose(
	dialog: ReturnType<typeof within>,
	field: string,
	option: string,
) {
	await userEvent.click(dialog.getByLabelText(field));
	await userEvent.click(
		await screen.findByRole("option", { name: new RegExp(`^${option}`) }),
	);
}

const save = (dialog: ReturnType<typeof within>) =>
	dialog.getByRole("button", { name: "Save as a new version" });

test("every network can be picked, and one on another axis says how it differs, but not one whose labels name the same times", async () => {
	// Arrange
	arrange({ "iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } } });
	const dialog = await openCopy();

	// Act
	await userEvent.click(dialog.getByLabelText("Network"));

	// Assert
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		"iberia-base (this network)",
		"iberia-high-re",
		"iberia-20406 timesteps, not 3",
		"iberia-one-step1 timestep, not 3",
		"iberia-other-form",
		"iberia-reorderedSame length, label 2 is 2030-01-01T02:00",
	]);
	expect(
		options.map((option) => option.getAttribute("aria-disabled") === "true"),
	).toEqual([false, false, false, false, false, false]);
});

test("a series from another network is previewed and saved as one version with If-Match, a title and the source named", async () => {
	// Arrange
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-high-re": { generators: { p_max_pu: { "ES1-wind": 3 } } },
	});
	serveSource(
		"iberia-high-re",
		"p_max_pu",
		"ES1-wind",
		[0.1, 0.2, 0.3],
		"a1b2c3d4e5f6",
	);
	const writes = captureWrites();
	const dialog = await openCopy();

	// Act
	await choose(dialog, "Network", "iberia-high-re");
	await waitFor(() => expect(stat(dialog, "Mean")).toHaveTextContent("0.2"));
	expect(dialog.queryByText(/no conversion/)).not.toBeInTheDocument();
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]).toEqual({
		component: "ES1-solar",
		ifMatch: '"v-7"',
		title: "Copy p_max_pu of ES1-wind into p_max_pu of ES1-solar",
		description:
			"Copied from p_max_pu of ES1-wind in iberia-high-re, version a1b2c3d4.",
		body: { values: [0.1, 0.2, 0.3] },
	});
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Copy from another series" }),
		).not.toBeInTheDocument(),
	);
});

test("the target is not offered as its own source, and a source in another unit warns but can be saved", async () => {
	// Arrange
	arrange({
		"iberia-base": {
			generators: {
				p_max_pu: { "ES1-solar": 3 },
				p_set: { "ES1-ccgt": 3 },
			},
		},
	});
	serveSource("iberia-base", "p_set", "ES1-ccgt", [300, 310, 320]);
	const dialog = await openCopy();
	await userEvent.click(
		dialog.getByRole("checkbox", { name: "Any attribute" }),
	);

	// Act
	await userEvent.click(dialog.getByLabelText("Component"));

	// Assert
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual(["ES1-ccgt"]);
	await userEvent.keyboard("{Escape}");
	expect(await dialog.findByText("MW into per unit")).toBeInTheDocument();
	expect(
		dialog.getByText(
			"p_set of ES1-ccgt is in MW; p_max_pu is in per unit. The values are copied as they are, with no conversion.",
		),
	).toBeInTheDocument();
	await waitFor(() => expect(save(dialog)).toBeEnabled());
});

test("a network holding no other series says so and leaves Save off", async () => {
	// Arrange
	arrange({ "iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } } });

	// Act
	const dialog = await openCopy();

	// Assert
	expect(
		await dialog.findByText("iberia-base holds no other p_max_pu series."),
	).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();
});

test("a source holding the series already saves nothing", async () => {
	// Arrange
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-high-re": { generators: { p_max_pu: { "ES1-wind": 3 } } },
	});
	serveSource("iberia-high-re", "p_max_pu", "ES1-wind", [0.5, 0.6, 0.7]);
	const writes = captureWrites();
	const dialog = await openCopy();
	await choose(dialog, "Network", "iberia-high-re");
	await waitFor(() => expect(stat(dialog, "Mean")).toHaveTextContent("0.6"));

	// Act
	await userEvent.click(save(dialog));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	expect(writes).toEqual([]);
});

test("a 412 offers to reload, and a save after it sends the version read then", async () => {
	// Arrange
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-high-re": { generators: { p_max_pu: { "ES1-wind": 3 } } },
	});
	serveSource("iberia-high-re", "p_max_pu", "ES1-wind", [0.1, 0.2, 0.3]);
	let refuse = true;
	const writes = captureWrites(() =>
		refuse
			? problemResponse(
					412,
					"precondition-failed",
					"The network changed since version v-7.",
				)
			: undefined,
	);
	const dialog = await openCopy();
	await choose(dialog, "Network", "iberia-high-re");
	await waitFor(() => expect(stat(dialog, "Mean")).toHaveTextContent("0.2"));

	// Act
	await userEvent.click(save(dialog));
	expect(
		await dialog.findByText("iberia-base changed since you opened it."),
	).toBeInTheDocument();
	refuse = false;
	serveSeries([0.5, 0.6, 0.8], LABELS, "v-8");
	await userEvent.click(dialog.getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			dialog.queryByText("iberia-base changed since you opened it."),
		).not.toBeInTheDocument(),
	);
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(2));
	expect(writes.map(({ ifMatch }) => ifMatch)).toEqual(['"v-7"', '"v-8"']);
});

test("reopened with its source already read, the dialog still writes the title", async () => {
	// Arrange
	arrange({
		"iberia-base": {
			generators: { p_max_pu: { "ES1-solar": 3, "ES1-wind": 3 } },
		},
	});
	serveSource("iberia-base", "p_max_pu", "ES1-wind", [0.1, 0.2, 0.3]);
	let dialog = await openCopy();
	await waitFor(() => expect(stat(dialog, "Mean")).toHaveTextContent("0.2"));
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Copy from another series" }),
		).not.toBeInTheDocument(),
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Copy from another series" }),
	);
	dialog = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);

	// Assert
	await waitFor(() =>
		expect(dialog.getByLabelText("Version title")).toHaveValue(
			"Copy p_max_pu of ES1-wind into p_max_pu of ES1-solar",
		),
	);
});

test("the same attribute is offered first, and Any attribute opens up the rest", async () => {
	// Arrange
	arrange({
		"iberia-base": {
			generators: {
				p_max_pu: { "ES1-solar": 3, "ES1-wind": 3 },
				p_set: { "ES1-ccgt": 3 },
			},
		},
		"iberia-high-re": {
			generators: { p_max_pu: { "ES1-hydro": 3 }, p_set: { "ES1-gas": 3 } },
		},
	});
	const dialog = await openCopy();
	await choose(dialog, "Network", "iberia-high-re");

	// Act
	await userEvent.click(dialog.getByLabelText("Component"));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual(["ES1-hydro"]);
	expect(dialog.queryByLabelText("Attribute")).not.toBeInTheDocument();
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		dialog.getByRole("checkbox", { name: "Any attribute" }),
	);
	await userEvent.click(dialog.getByLabelText("Component"));
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual(["ES1-hydro", "ES1-gas"]);
	await userEvent.keyboard("{Escape}");
	expect(dialog.getByLabelText("Attribute")).toBeInTheDocument();
});

test("a network on another axis is offered with its fit, and the fitted values are the ones written", async () => {
	// Arrange
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-2040": { generators: { p_max_pu: { "ES1-wind": 6 } } },
	});
	serveSource(
		"iberia-2040",
		"p_max_pu",
		"ES1-wind",
		[1, 3, 5, 7, 9, 11],
		"a1b2c3d4e5f6",
		HALF_HOURLY_2040,
	);
	const writes = captureWrites();
	const dialog = await openCopy();

	// Act
	await choose(dialog, "Network", "iberia-2040");

	// Assert
	expect(
		await dialog.findByRole("region", {
			name: "Fit to the network's timesteps",
		}),
	).toBeInTheDocument();
	await waitFor(() => expect(stat(dialog, "Mean")).toHaveTextContent("6"));
	await userEvent.click(save(dialog));
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]).toMatchObject({
		title: "Copy p_max_pu of ES1-wind into p_max_pu of ES1-solar",
		description: expect.stringContaining(
			"Copied from p_max_pu of ES1-wind in iberia-2040, version a1b2c3d4",
		),
		body: { values: [2, 6, 10] },
	});
});

test("a source that cannot be fitted says why and leaves Save off", async () => {
	// Arrange
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-reordered": { generators: { p_max_pu: { "ES1-wind": 3 } } },
	});
	serveSource(
		"iberia-reordered",
		"p_max_pu",
		"ES1-wind",
		[0.1, 0.2, 0.3],
		"v3",
		["a", "b", "c"],
	);
	const dialog = await openCopy();

	// Act
	await choose(dialog, "Network", "iberia-reordered");

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"iberia-reordered's timestep 1 is not an ISO 8601 date and time.",
	);
	expect(save(dialog)).toBeDisabled();
});

test("a copy across years says so in the source's words, never a file's", async () => {
	// Arrange
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-2040": { generators: { p_max_pu: { "ES1-wind": 6 } } },
	});
	serveSource(
		"iberia-2040",
		"p_max_pu",
		"ES1-wind",
		[1, 3, 5, 7, 9, 11],
		"a1b2c3d4e5f6",
		HALF_HOURLY_2040,
	);
	const writes = captureWrites();
	const dialog = await openCopy();

	// Act
	await choose(dialog, "Network", "iberia-2040");

	// Assert
	const fit = await dialog.findByRole("region", {
		name: "Fit to the network's timesteps",
	});
	expect(
		within(fit).getByText("The source network's 2040 is matched to 2030", {
			exact: false,
		}),
	).toBeInTheDocument();
	expect(within(fit).getByText("Source")).toBeInTheDocument();
	expect(fit).not.toHaveTextContent(/file/i);
	await userEvent.click(save(dialog));
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.description).not.toMatch(/file/i);
});

test("a copy that shares no labels with the network says so in the source's words", async () => {
	// Arrange
	arrange(
		{
			"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
			"iberia-reordered": { generators: { p_max_pu: { "ES1-wind": 3 } } },
		},
		["a", "b", "c"],
	);
	serveSource(
		"iberia-reordered",
		"p_max_pu",
		"ES1-wind",
		[0.1, 0.2, 0.3],
		"v3",
		["x", "y", "z"],
	);
	const dialog = await openCopy();

	// Act
	await choose(dialog, "Network", "iberia-reordered");

	// Assert
	const alert = await dialog.findByRole("alert");
	expect(alert).toHaveTextContent(
		"No row of the source network is on the network's timesteps.",
	);
	expect(alert).not.toHaveTextContent(/file/i);
});

test("a copy the server reports as not created says Nothing changed", async () => {
	// Arrange
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-high-re": { generators: { p_max_pu: { "ES1-wind": 3 } } },
	});
	serveSource("iberia-high-re", "p_max_pu", "ES1-wind", [0.1, 0.2, 0.3]);
	const writes = captureWrites(() =>
		HttpResponse.json({
			version_id: "v-9",
			version_number: 9,
			title: "update series",
			created_at: "2026-10-11T08:00:00Z",
			created: false,
			changed: [],
			unchanged: [
				{ type: "generators", attribute: "p_max_pu", component: "ES1-solar" },
			],
		}),
	);
	const dialog = await openCopy();
	await choose(dialog, "Network", "iberia-high-re");
	await waitFor(() => expect(stat(dialog, "Mean")).toHaveTextContent("0.2"));

	// Act
	await userEvent.click(save(dialog));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	expect(writes).toHaveLength(1);
});

test("a copied series sends series_edited once, with the component type and no name", async () => {
	// Arrange
	const track = startUserpilot();
	arrange({
		"iberia-base": { generators: { p_max_pu: { "ES1-solar": 3 } } },
		"iberia-high-re": { generators: { p_max_pu: { "ES1-wind": 3 } } },
	});
	serveSource(
		"iberia-high-re",
		"p_max_pu",
		"ES1-wind",
		[0.1, 0.2, 0.3],
		"a1b2c3d4e5f6",
	);
	const writes = captureWrites();
	const dialog = await openCopy();
	await choose(dialog, "Network", "iberia-high-re");
	await waitFor(() => expect(stat(dialog, "Mean")).toHaveTextContent("0.2"));

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("series_edited", {
		component_type: "generators",
	});
});
