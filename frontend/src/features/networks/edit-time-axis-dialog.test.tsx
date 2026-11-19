import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSeriesIndexSeries } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndexSeries";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getSliceNetworkTimestepsMockHandler,
	getWriteNetworkTimestepsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { act } from "react";
import { expect, test } from "vitest";
import { readDraft, writeDraft } from "#/features/components/draft/store";
import {
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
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

const TIMESTEPS = "*/projects/:project/networks/:name/timesteps";

const HOURS = [
	"2030-01-01T00:00",
	"2030-01-01T01:00",
	"2030-01-01T02:00",
	"2030-01-01T03:00",
	"2030-01-01T04:00",
];

interface Sent {
	ifMatch: string | null;
	body: unknown;
}

function serveAxis(timesteps: string[], series: NetworkSeriesIndexSeries = {}) {
	const state = {
		network: network("Iberia 2035", "iberia-base", {
			version_id: "v-7",
			timesteps,
		}) as Network,
		series,
		written: [] as Sent[],
		sliced: [] as Sent[],
	};
	server.use(
		getGetNetworkMockHandler(() => state.network),
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: state.network.version_id ?? "",
			series: state.series,
		})),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Load", "loads"),
				componentTypeSummary("StorageUnit", "storage_units"),
			]),
		),
		getWriteNetworkTimestepsMockHandler(async ({ request }) => {
			const body = (await request.json()) as { timesteps: string[] };
			state.written.push({ ifMatch: request.headers.get("If-Match"), body });
			state.network = {
				...state.network,
				version_id: "v-8",
				timesteps: body.timesteps,
			};
			return version(8, "Replaced the time axis", {
				parent_version_id: "v-7",
			});
		}),
		getSliceNetworkTimestepsMockHandler(async ({ request }) => {
			const body = (await request.json()) as { keep: string[] };
			state.sliced.push({ ifMatch: request.headers.get("If-Match"), body });
			state.network = {
				...state.network,
				version_id: "v-8",
				timesteps: body.keep,
			};
			return { ...version(8, "Sliced the time axis"), warnings: [] };
		}),
	);
	return state;
}

function timeAxisOf() {
	return within(screen.getByRole("region", { name: "Time axis" }));
}

async function openEditor() {
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Time axis" });
	await userEvent.click(
		await timeAxisOf().findByRole("button", { name: "Edit time axis" }),
	);
	return screen.findByRole("dialog", { name: "Edit time axis" });
}

async function choose(dialog: HTMLElement, field: string, label: string) {
	await userEvent.click(within(dialog).getByRole("combobox", { name: field }));
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Find a timestep" }),
		label,
	);
	await userEvent.click(await screen.findByRole("option", { name: label }));
}

function hourlyLabels(count: number): string[] {
	const start = Date.UTC(2030, 0, 1);
	return Array.from({ length: count }, (_, hour) =>
		new Date(start + hour * 3_600_000).toISOString().slice(0, 16),
	);
}

const EIGHT_SERIES: NetworkSeriesIndexSeries = {
	generators: {
		p_max_pu: { wind_north: 5, solar_south: 5 },
		marginal_cost: { gas_ccgt: 5 },
	},
	loads: { p_set: { load_city: 5, load_industry: 5 } },
	storage_units: { inflow: { hydro_duero: 5, hydro_tajo: 5, hydro_ebro: 5 } },
};

async function typeInto(dialog: HTMLElement, field: string, text: string) {
	const input = within(dialog).getByLabelText(field);
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

function labelsEvery(count: number, minutes: number, form = "T"): string[] {
	const start = Date.UTC(2030, 0, 1);
	return Array.from({ length: count }, (_, index) =>
		new Date(start + index * minutes * 60_000)
			.toISOString()
			.slice(0, 16)
			.replace("T", form),
	);
}

const DAY = labelsEvery(24, 60);

test("with no input series, Edit time axis opens on the current axis and replaces it with the version's If-Match", async () => {
	// Arrange
	const state = serveAxis(DAY);
	const dialog = await openEditor();

	// Assert
	expect(within(dialog).getByLabelText("Starts")).toHaveValue(
		"2030-01-01T00:00",
	);
	expect(
		within(dialog).getByLabelText("A length or an end date"),
	).toHaveTextContent("for");
	expect(within(dialog).getByLabelText("Length")).toHaveValue("1");
	expect(within(dialog).getByLabelText("Length unit")).toHaveTextContent("day");
	expect(within(dialog).getByLabelText("Step")).toHaveTextContent("Hourly");
	expect(
		await within(dialog).findByText(
			"No input series use the axis, so it can be replaced.",
		),
	).toBeInTheDocument();

	// Act
	await typeInto(dialog, "Length", "2");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	expect(
		await screen.findByText("Replaced the time axis of iberia-base."),
	).toBeInTheDocument();
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: { timesteps: labelsEvery(48, 60, " "), title: "Edit time axis" },
		},
	]);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(await timeAxisOf().findByText("2030-01-02 23:00")).toBeInTheDocument();
});

test("an hourly axis opened with until shows its last timestep as the end", async () => {
	// Arrange
	serveAxis(DAY);
	const dialog = await openEditor();

	// Act
	await userEvent.click(
		within(dialog).getByLabelText("A length or an end date"),
	);
	await userEvent.click(await screen.findByRole("option", { name: "until" }));

	// Assert
	expect(within(dialog).getByLabelText("End date")).toHaveValue(
		"2030-01-01T23:00",
	);
});

test("Edit time axis states the current axis under its title", async () => {
	// Arrange
	serveAxis(
		labelsEvery(8760, 60, " ").map((label) => label.replace("2030", "2026")),
	);

	// Act
	const dialog = await openEditor();

	// Assert
	expect(dialog).toHaveAccessibleDescription(
		"Now 8,760 steps · 2026-01-01 00:00 to 2026-12-31 23:00",
	);
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		"8,760 steps · 2026-01-01 00:00 to 2026-12-31 23:00",
	);
});

test("an axis that names the timesteps held, in another form, is not written again", async () => {
	// Arrange
	const state = serveAxis(DAY);
	const dialog = await openEditor();
	await within(dialog).findByText(
		"No input series use the axis, so it can be replaced.",
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(state.written).toEqual([]);
});

test("an axis that differs only past the milliseconds is written", async () => {
	// Arrange
	const state = serveAxis(DAY.map((label) => `${label}:00.0001`));
	const dialog = await openEditor();
	await within(dialog).findByText(
		"No input series use the axis, so it can be replaced.",
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	await waitFor(() => expect(state.written).toHaveLength(1));
});

test.each([
	[
		"an irregular axis",
		["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T03:00"],
	],
	[
		"a step the dialog does not offer",
		["2030-01-01T00:00", "2030-01-01T00:07"],
	],
])("%s opens on Upload CSV and names the current axis", async (_, labels) => {
	// Arrange
	serveAxis(labels);

	// Act
	const dialog = await openEditor();

	// Assert
	expect(
		within(dialog).getByRole("tab", { name: "Upload CSV" }),
	).toHaveAttribute("aria-selected", "true");
	expect(within(dialog).queryByRole("tab", { name: "None" })).toBeNull();
	expect(dialog).toHaveTextContent(
		`Now ${labels.length} steps · ${labels[0]} to ${labels.at(-1)}`,
	);
});

test.each<[string, string[], string, string | undefined, string]>([
	[
		"an hourly axis labelled with a space and seconds",
		DAY.map((label) => `${label.replace("T", " ")}:00`),
		"Hourly",
		undefined,
		"24 steps · 2030-01-01 00:00 to 2030-01-01 23:00",
	],
	[
		"a monthly axis",
		["2030-01-31T00:00", "2030-02-28T00:00", "2030-03-31T00:00"],
		"Monthly",
		undefined,
		"3 steps · 2030-01-31 00:00 to 2030-03-31 00:00",
	],
	[
		"an axis of every 5 years",
		["2025-01-01T00:00", "2030-01-01T00:00", "2035-01-01T00:00"],
		"Custom",
		"5 years",
		"3 steps · 2025-01-01 00:00 to 2035-01-01 00:00",
	],
	[
		"an axis of every 3 days",
		["2030-01-01T00:00", "2030-01-04T00:00"],
		"Custom",
		"3 days",
		"2 steps · 2030-01-01 00:00 to 2030-01-04 00:00",
	],
	[
		"an axis of every 48 hours",
		["2030-01-01T00:00", "2030-01-03T00:00"],
		"Custom",
		"2 days",
		"2 steps · 2030-01-01 00:00 to 2030-01-03 00:00",
	],
	[
		"a quarterly axis",
		["2030-01-01T00:00", "2030-04-01T00:00", "2030-07-01T00:00"],
		"Quarterly",
		undefined,
		"3 steps · 2030-01-01 00:00 to 2030-07-01 00:00",
	],
	[
		"an axis of every 15 minutes for a day",
		labelsEvery(96, 15),
		"Custom",
		"15 minutes",
		"96 steps · 2030-01-01 00:00 to 2030-01-01 23:45",
	],
	[
		"an axis of every 12 months",
		["2030-03-31T00:00", "2031-03-31T00:00"],
		"Yearly",
		undefined,
		"2 steps · 2030-03-31 00:00 to 2031-03-31 00:00",
	],
	[
		"a weekly axis",
		["2030-01-01T00:00", "2030-01-08T00:00"],
		"Weekly",
		undefined,
		"2 steps · 2030-01-01 00:00 to 2030-01-08 00:00",
	],
	[
		"a daily axis at 07:00",
		["2030-01-01T07:00", "2030-01-02T07:00"],
		"Daily",
		undefined,
		"2 steps · 2030-01-01 07:00 to 2030-01-02 07:00",
	],
])(
	"%s opens on Define with its step and makes the same axis",
	async (_, labels, step, custom, summary) => {
		// Arrange
		serveAxis(labels);

		// Act
		const dialog = await openEditor();

		// Assert
		expect(within(dialog).getByRole("tab", { name: "Define" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		expect(within(dialog).getByLabelText("Step")).toHaveTextContent(step);
		if (custom === undefined) {
			expect(within(dialog).queryByLabelText("Every")).toBeNull();
		} else {
			const [every, unit] = custom.split(" ");
			const field = within(dialog).getByLabelText("Every");
			expect(
				field instanceof HTMLInputElement
					? field.value
					: field.textContent?.match(/\d+/)?.[0],
			).toBe(every);
			expect(within(dialog).getByLabelText("Every unit")).toHaveTextContent(
				unit ?? "",
			);
		}
		expect(within(dialog).getByRole("status")).toHaveTextContent(summary);
	},
);

test.each([
	["a single hourly step", ["2030-01-01T00:00"], "1", "hour", "Hourly"],
	["five hourly steps", HOURS, "5", "hours", "Hourly"],
	["24 hourly steps", DAY, "1", "day", "Hourly"],
	["8 steps of 15 minutes", labelsEvery(8, 15), "2", "hours", "Custom"],
])(
	"%s opens on Define with the length it spans",
	async (_, labels, length, unit, step) => {
		// Arrange
		serveAxis(labels);

		// Act
		const dialog = await openEditor();

		// Assert
		expect(within(dialog).getByRole("tab", { name: "Define" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		expect(within(dialog).getByLabelText("Length")).toHaveValue(length);
		expect(within(dialog).getByLabelText("Length unit")).toHaveTextContent(
			unit,
		);
		expect(within(dialog).getByLabelText("Step")).toHaveTextContent(step);
		expect(within(dialog).getByRole("status")).toHaveTextContent(
			`${labels.length === 1 ? "1 step" : `${labels.length} steps`} ·`,
		);
	},
);

test("a one-step axis is named by its time alone, in the Now line and the summary", async () => {
	// Arrange
	serveAxis(["2030-01-01T00:00"]);

	// Act
	const dialog = await openEditor();

	// Assert
	expect(dialog).toHaveAccessibleDescription("Now 1 step · 2030-01-01T00:00");
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		/^1 step · 2030-01-01 00:00$/,
	);
});

test("with input series held, the dialog names the series in the way and slices to the chosen range", async () => {
	// Arrange
	const state = serveAxis(HOURS, EIGHT_SERIES);
	const dialog = await openEditor();

	// Assert
	expect(
		await within(dialog).findByText(
			"8 input series use this axis, so it cannot be replaced",
		),
	).toBeInTheDocument();
	expect(
		within(dialog)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual([
		"Generatorwind_north · p_max_pu",
		"Generatorsolar_south · p_max_pu",
		"Generatorgas_ccgt · marginal_cost",
		"Loadload_city · p_set",
		"Loadload_industry · p_set",
		"StorageUnithydro_duero · inflow",
		"+2 more",
	]);
	expect(
		within(dialog).queryByRole("button", { name: "Replace time axis" }),
	).toBeNull();

	// Act
	await choose(dialog, "From", "2030-01-01T01:00");
	await choose(dialog, "To (inclusive)", "2030-01-01T03:00");

	// Assert
	expect(dialog).toHaveTextContent(
		"Keeps 3 of 5 timesteps and cuts all 8 series to match, in one version.",
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Slice to range" }),
	);

	// Assert
	expect(
		await screen.findByText("Sliced iberia-base to 3 timesteps."),
	).toBeInTheDocument();
	expect(state.sliced).toEqual([
		{ ifMatch: '"v-7"', body: { keep: HOURS.slice(1, 4) } },
	]);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(await timeAxisOf().findByText("2030-01-01 01:00")).toBeInTheDocument();
	expect(timeAxisOf().getByText("2030-01-01 03:00")).toBeInTheDocument();
});

test("a range ending before it starts is refused before it is sent", async () => {
	// Arrange
	const state = serveAxis(HOURS, EIGHT_SERIES);
	const dialog = await openEditor();
	await within(dialog).findByText(
		"8 input series use this axis, so it cannot be replaced",
	);

	// Act
	await choose(dialog, "From", "2030-01-01T03:00");
	await choose(dialog, "To (inclusive)", "2030-01-01T01:00");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Slice to range" }),
	);

	// Assert
	expect(
		await within(dialog).findByText("The end is before the start."),
	).toBeInTheDocument();
	expect(state.sliced).toEqual([]);
});

test("on a 100,000-step axis the From picker lists 50 labels and narrows to the ones typed", async () => {
	// Arrange
	serveAxis(hourlyLabels(100_000), EIGHT_SERIES);
	const dialog = await openEditor();
	await within(dialog).findByText(
		"8 input series use this axis, so it cannot be replaced",
	);

	// Act
	await userEvent.click(within(dialog).getByRole("combobox", { name: "From" }));
	const search = await screen.findByRole("combobox", {
		name: "Find a timestep",
	});

	// Assert
	expect(screen.getAllByRole("option")).toHaveLength(50);
	expect(
		screen.getByText("Showing 50 of 100,000 timesteps. Type to narrow."),
	).toBeInTheDocument();

	// Act
	await userEvent.type(search, "2035-06-01T0");

	// Assert
	expect(
		screen.getAllByRole("option").map((option) => option.textContent),
	).toEqual(Array.from({ length: 10 }, (_, hour) => `2035-06-01T0${hour}:00`));

	// Act
	await userEvent.click(
		screen.getByRole("option", { name: "2035-06-01T05:00" }),
	);

	// Assert
	expect(
		within(dialog).getByRole("combobox", { name: "From" }),
	).toHaveTextContent("2035-06-01T05:00");
});

test("a replace refused for the series it would orphan shows them and offers the slice", async () => {
	// Arrange
	serveAxis(DAY);
	server.use(
		http.put(TIMESTEPS, () => {
			return problemResponse(
				409,
				"timesteps-have-series",
				"the network holds 1 input series aligned to its timesteps",
				{
					errors: [
						{
							location: "Generator.wind.north.p_max_pu",
							message: "holds a series on the timesteps",
						},
					],
				},
			);
		}),
	);
	const dialog = await openEditor();
	await within(dialog).findByText(
		"No input series use the axis, so it can be replaced.",
	);
	await typeInto(dialog, "Length", "2");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	expect(
		await within(dialog).findByText(
			"1 input series uses this axis, so it cannot be replaced",
		),
	).toBeInTheDocument();
	expect(
		within(dialog)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(["Generatorwind.north · p_max_pu"]);
	expect(
		within(dialog).getByRole("button", { name: "Slice to range" }),
	).toBeInTheDocument();
});

test("a stale version offers to reload, and the next replace names the version reloaded", async () => {
	// Arrange
	const state = serveAxis(DAY);
	server.use(
		http.put(TIMESTEPS, async ({ request }) => {
			const ifMatch = request.headers.get("If-Match");
			state.written.push({ ifMatch, body: await request.json() });
			if (ifMatch === '"v-7"') {
				state.network = { ...state.network, version_id: "v-9" };
				return problemResponse(412, "precondition-failed", "stale");
			}
			return HttpResponse.json(version(10, "Replaced the time axis"));
		}),
	);
	const dialog = await openEditor();
	await within(dialog).findByText(
		"No input series use the axis, so it can be replaced.",
	);
	await typeInto(dialog, "Length", "2");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	expect(
		await within(dialog).findByText("iberia-base changed since you opened it."),
	).toBeInTheDocument();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText("iberia-base changed since you opened it."),
		).toBeNull(),
	);
	await typeInto(dialog, "Length", "2");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	expect(
		await screen.findByText("Replaced the time axis of iberia-base."),
	).toBeInTheDocument();
	expect(state.written.map((sent) => sent.ifMatch)).toEqual(['"v-7"', '"v-9"']);
});

test("a reload that fails says why and keeps the offer", async () => {
	// Arrange
	serveAxis(DAY);
	server.use(
		http.put(TIMESTEPS, async () => {
			server.use(
				http.get("*/projects/:project/networks/:name", () =>
					problemResponse(503, "unavailable", "The warehouse is down."),
				),
			);
			return problemResponse(412, "precondition-failed", "stale");
		}),
	);
	const dialog = await openEditor();
	await within(dialog).findByText(
		"No input series use the axis, so it can be replaced.",
	);
	await typeInto(dialog, "Length", "2");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);
	await within(dialog).findByText("iberia-base changed since you opened it.");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await within(dialog).findByText("The warehouse is down."),
	).toBeInTheDocument();
	expect(within(dialog).getByRole("button", { name: "Reload" })).toBeEnabled();
});

test("Upload CSV of several columns replaces the axis with the column clicked", async () => {
	// Arrange
	const state = serveAxis(HOURS);
	const dialog = await openEditor();
	await userEvent.click(
		within(dialog).getByRole("tab", { name: "Upload CSV" }),
	);
	await userEvent.upload(
		within(dialog).getByLabelText("Timestep labels"),
		new File(
			["id,timestep,load\n1,winter peak,5\n2,winter night,4\n3,spring day,3\n"],
			"axis.csv",
			{ type: "text/csv" },
		),
	);
	const table = await within(dialog).findByRole("table", {
		name: "File columns",
	});

	// Act
	await userEvent.click(
		within(table).getByRole("button", { name: /^Column 2\b/ }),
	);

	// Assert
	expect(
		within(table).getByRole("button", { name: /^Column 2\b/ }),
	).toHaveAccessibleName("Column 2: Timestep");
	expect(await within(dialog).findByRole("status")).toHaveTextContent(
		"3 timesteps · header “timestep” skipped · no repeats",
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	expect(
		await screen.findByText("Replaced the time axis of iberia-base."),
	).toBeInTheDocument();
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: {
				timesteps: ["winter peak", "winter night", "spring day"],
				title: "Edit time axis",
			},
		},
	]);
});

test("Upload CSV of 200 columns shows the column picked from the list in the list", async () => {
	// Arrange
	serveAxis(HOURS);
	const dialog = await openEditor();
	await userEvent.click(
		within(dialog).getByRole("tab", { name: "Upload CSV" }),
	);
	const header = Array.from({ length: 200 }, (_, index) => `h${index + 1}`);
	const values = Array.from({ length: 200 }, (_, index) => `t${index + 1}`);
	await userEvent.upload(
		within(dialog).getByLabelText("Timestep labels"),
		new File([`${header}\n${values}\n`], "axis.csv", { type: "text/csv" }),
	);
	await within(dialog).findByRole("table", { name: "File columns" });

	// Act
	await userEvent.click(
		within(dialog).getByRole("combobox", { name: "Pick a column" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Column 150: h150" }),
	);

	// Assert
	expect(
		within(dialog).getByRole("combobox", { name: "Pick a column" }),
	).toHaveTextContent("Column 150: h150");
});

test("A wide CSV preview scrolls in its own frame and does not widen the dialog", async () => {
	// Arrange
	serveAxis(HOURS);
	const dialog = await openEditor();
	await userEvent.click(
		within(dialog).getByRole("tab", { name: "Upload CSV" }),
	);

	// Act
	await userEvent.upload(
		within(dialog).getByLabelText("Timestep labels"),
		new File(["a,b,c\n1,2,3\n"], "axis.csv", { type: "text/csv" }),
	);
	const table = await within(dialog).findByRole("table", {
		name: "File columns",
	});

	// Assert
	expect(table.parentElement).toHaveClass("overflow-x-auto");
	for (const tag of ["fieldset", "form"]) {
		expect(table.closest(tag)).toHaveClass("min-w-0");
	}
	expect(table.closest("form")?.parentElement).toHaveClass("min-w-0");
});

test("replacing the time axis sends timesteps_changed once, with the count", async () => {
	// Arrange
	const track = startUserpilot();
	serveAxis(DAY);
	const dialog = await openEditor();
	await typeInto(dialog, "Length", "2");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);

	// Assert
	await screen.findByText("Replaced the time axis of iberia-base.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("timesteps_changed", { count: 48 });
});

test("slicing the time axis sends timesteps_changed once, with the count kept", async () => {
	// Arrange
	const track = startUserpilot();
	serveAxis(HOURS, EIGHT_SERIES);
	const dialog = await openEditor();
	await choose(dialog, "From", "2030-01-01T01:00");
	await choose(dialog, "To (inclusive)", "2030-01-01T03:00");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Slice to range" }),
	);

	// Assert
	await screen.findByText("Sliced iberia-base to 3 timesteps.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("timesteps_changed", { count: 3 });
});

test("a time axis edit leaves a pending draft stale, still based on the version it was made on", async () => {
	// Arrange
	serveAxis(DAY);
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			entries: [
				{
					op: "update",
					type: "generators",
					name: "ES1-ccgt",
					patch: { p_nom: 3600 },
					before: { p_nom: 3300 },
				},
			],
		}),
	);
	const dialog = await openEditor();
	await within(dialog).findByText(
		"No input series use the axis, so it can be replaced.",
	);
	await typeInto(dialog, "Length", "2");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Replace time axis" }),
	);
	await screen.findByText("Replaced the time axis of iberia-base.");

	// Assert
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(await within(bar).findByText("STALE")).toBeInTheDocument();
	expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-7");
});
