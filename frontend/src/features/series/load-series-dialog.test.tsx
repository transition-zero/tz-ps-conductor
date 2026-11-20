import { act, fireEvent } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { drawnLine, stubChartBox } from "#/test/canvas";
import { drop } from "#/test/drop";
import { problemResponse } from "#/test/problem";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { arrangeSeries, LABELS, openSheet, serveSeries } from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const SERIES =
	"*/projects/:project/networks/:name/series/generators/p_max_pu/:component";

const HOURS = [
	"2030-01-01T00:00",
	"2030-01-01T01:00",
	"2030-01-01T02:00",
	"2030-01-01T03:00",
	"2030-01-01T04:00",
	"2030-01-01T05:00",
];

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
		http.put(SERIES, async ({ request, params }) => {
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
		}),
	);
	return writes;
}

let restoreBox = () => {};
afterEach(() => {
	restoreBox();
	server.events.removeAllListeners("request:start");
	vi.restoreAllMocks();
});

async function openLoad(sheetButton: string) {
	restoreBox = stubChartBox(600, 160);
	const sheet = await openSheet(sheetButton);
	const load = await sheet.findByRole("button", { name: "Load from CSV" });
	await waitFor(() => expect(load).toBeEnabled());
	await userEvent.click(load);
	return within(await screen.findByRole("dialog", { name: /^Load / }));
}

async function choose(
	dialog: ReturnType<typeof within>,
	text: string,
	{
		name = "solar.csv",
		size,
		unreadable = false,
	}: { name?: string; size?: number; unreadable?: boolean } = {},
) {
	const file = new File([text], name, { type: "text/csv" });
	if (unreadable) {
		file.text = () => Promise.reject(new Error("NotFoundError"));
	}
	if (size !== undefined) {
		Object.defineProperty(file, "size", { value: size });
	}
	await userEvent.upload(
		dialog.getByLabelText("File", { selector: "input" }),
		file,
	);
	await act(async () => {});
}

async function pick(
	dialog: ReturnType<typeof within>,
	field: string,
	option: string,
) {
	await userEvent.click(dialog.getByLabelText(field));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

const THREE_HOURLY_2019 = [
	"utc_time,PT_pv,ES_south_pv",
	"2019-01-01T00:00,9,0",
	"2019-01-01T03:00,9,3",
].join("\n");

test("a 3-hourly 2019 file loads into an hourly 2030 axis as one titled version whose description names the fit", async () => {
	// Arrange
	arrangeSeries({ version: "v-9", timesteps: HOURS });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	expect(
		dialog.getByText("No series yet · 1 at every timestep"),
	).toBeInTheDocument();

	// Act
	await choose(dialog, THREE_HOURLY_2019);
	await pick(dialog, "Value column", "ES_south_pv");
	expect(dialog.getByText("2 rows · 3 columns")).toBeInTheDocument();
	expect(
		dialog.getByText("3-hourly, 1 Jan 2019 to 1 Jan 2019"),
	).toBeInTheDocument();
	expect(
		dialog.getByText("hourly, 1 Jan 2030 to 1 Jan 2030 · 6 timesteps"),
	).toBeInTheDocument();
	expect(
		dialog.getByRole("radio", { name: "Match by month, day and hour" }),
	).toBeChecked();
	expect(dialog.getByRole("radio", { name: "Straight line" })).toBeChecked();
	await userEvent.click(dialog.getByRole("button", { name: "Load 6 values" }));

	// Assert
	expect(
		await screen.findByText("Loaded p_max_pu for ES1-ccgt."),
	).toBeInTheDocument();
	expect(writes).toEqual([
		{
			component: "ES1-ccgt",
			ifMatch: '"v-9"',
			title: "Load p_max_pu for ES1-ccgt",
			description:
				"Loaded from solar.csv, column ES_south_pv: 3-hourly, 1 Jan 2019 to 1 Jan 2019. A straight line between the file's values. The file's 2019 is matched to 2030 by month, day and hour. The file ends at 1 Jan 2019 03:00, so the last 2 timesteps hold its last value.",
			body: { values: [0, 1, 2, 3, 3, 3] },
		},
	]);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: /^Load / }),
		).not.toBeInTheDocument(),
	);
});

test("match by position from the start, holding the last value, writes the file's elapsed time", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	await choose(
		dialog,
		["utc_time,pv", "2019-06-01T00:00,0", "2019-06-01T03:00,3"].join("\n"),
	);

	// Act
	await userEvent.click(
		dialog.getByRole("radio", { name: "Match by position from the start" }),
	);
	await userEvent.click(
		dialog.getByRole("radio", { name: "Hold the last value" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Load 6 values" }));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [0, 0, 0, 3, 3, 3] });
	expect(writes[0]?.description).toContain(
		"The last value held between the file's values. The file's first time, 1 Jun 2019 00:00, is matched to the network's first, keeping the time between them.",
	);
});

test("a finer file takes the mean within each timestep, or the value at the timestep when chosen", async () => {
	// Arrange
	arrangeSeries({ timesteps: ["2030-01-01T00:00", "2030-01-01T03:00"] });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	await choose(
		dialog,
		["utc_time,pv", ...HOURS.map((hour, index) => `${hour},${index}`)].join(
			"\n",
		),
	);
	expect(
		dialog.getByText(
			"Each timestep takes the mean of the file's values within it.",
		),
	).toBeInTheDocument();
	expect(
		dialog.getByRole("radio", { name: "Mean within the timestep" }),
	).toBeChecked();

	// Act
	await userEvent.click(
		dialog.getByRole("radio", { name: "Value at the timestep" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Load 2 values" }));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [0, 3] });
	expect(writes[0]?.description).toContain(
		"Each timestep takes the file's value at its start.",
	);
});

test("the value at the timestep is not kept when the file is replaced by one that is not finer", async () => {
	// Arrange
	arrangeSeries({ timesteps: ["2030-01-01T01:00", "2030-01-01T04:00"] });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	await choose(
		dialog,
		["utc_time,pv", ...HOURS.map((hour, index) => `${hour},${index}`)].join(
			"\n",
		),
	);
	await userEvent.click(
		dialog.getByRole("radio", { name: "Value at the timestep" }),
	);

	// Act
	await choose(
		dialog,
		[
			"utc_time,pv",
			"2030-01-01T00:00,0",
			"2030-01-01T03:00,3",
			"2030-01-01T06:00,6",
		].join("\n"),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Load 2 values" }));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [3, 6] });
	expect(writes[0]?.description).not.toContain("value at its start");
});

test("a network without regular dates matches by label and offers no year choice", async () => {
	// Arrange
	arrangeSeries({ timesteps: ["d1h1", "d1h2", "d1h3"] });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(dialog, ["label,pv", "d1h1,1", "d1h3,3"].join("\n"));

	// Assert
	expect(
		dialog.getByText(
			"1 timestep has no row in the file, so it is filled the same way.",
		),
	).toBeInTheDocument();
	expect(
		dialog.queryByRole("radiogroup", { name: "Years differ" }),
	).not.toBeInTheDocument();
	expect(
		dialog.getByRole("radiogroup", { name: "Between the file's values" }),
	).toBeInTheDocument();
	await userEvent.click(dialog.getByRole("button", { name: "Load 3 values" }));
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [1, 2, 3] });
});

test("the preview draws the file's points over the fitted series", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(dialog, THREE_HOURLY_2019);

	// Assert
	const chart = dialog.getByRole("img", {
		name: "The file's points and the fitted series",
	});
	expect(chart).toHaveAttribute("data-markers", "2");
	expect(chart).toHaveAttribute("data-points", "6");
	expect(drawnLine().length).toBeGreaterThanOrEqual(6);
	const legend = within(dialog.getByRole("figure"));
	expect(legend.getByText("File")).toBeInTheDocument();
	expect(legend.getByText("Loaded, hourly")).toBeInTheDocument();
});

test.each([
	[
		"an uneven dated axis",
		["2030-01-01T00:00", "2030-01-02T00:00", "2030-01-09T00:00"],
		["utc_time,pv", "2030-01-01T00:00,1", "2030-01-09T00:00,3"],
	],
	[
		"labels with an offset",
		["2030-01-01T00:00+01", "2030-01-01T01:00+01", "2030-01-01T02:00+01"],
		["utc_time,pv", "2030-01-01T00:00+01,1", "2030-01-01T02:00+01,3"],
	],
])(
	"the preview draws the file's points on %s",
	async (_name, timesteps, rows) => {
		// Arrange
		arrangeSeries({ timesteps });
		const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

		// Act
		await choose(dialog, rows.join("\n"));

		// Assert
		const chart = dialog.getByRole("img", {
			name: "The file's points and the fitted series",
		});
		expect(Number(chart.getAttribute("data-markers"))).toBeGreaterThan(0);
	},
);

test("the drop zone states the 50 MB cap, and a larger file is refused before it is read", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	expect(
		dialog.getByText("Drop a .csv file of up to 50 MB here, or"),
	).toBeInTheDocument();

	// Act
	await choose(dialog, THREE_HOURLY_2019, { size: 50_000_001 });

	// Assert
	expect(
		await dialog.findByText("The file is over 50 MB, the most a load takes."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Load / })).toBeDisabled();
	expect(dialog.queryByText("2 rows · 3 columns")).not.toBeInTheDocument();
});

test("a file the browser cannot read is refused with a message", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(dialog, THREE_HOURLY_2019, { unreadable: true });

	// Assert
	expect(
		await dialog.findByText("The file could not be read."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Load / })).toBeDisabled();
});

test("a time that is not a date and time is refused on the time column", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(dialog, ["time,pv", "1 Jan 2030 00:00,1"].join("\n"));

	// Assert
	expect(
		await dialog.findByText(
			/Row 2's time 1 Jan 2030 00:00 is not a date and time\./,
		),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Load / })).toBeDisabled();
});

test("a file a spreadsheet saved with US dates loads in a US browser, and the description says how its dates were read", async () => {
	// Arrange
	vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
	arrangeSeries({ version: "v-9", timesteps: HOURS });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(
		dialog,
		[
			"time,pv",
			"1/1/2030 12:00 AM,1",
			"1/1/2030 1:00 AM,2",
			"1/1/2030 2:00 AM,3",
			"1/1/2030 3:00 AM,4",
			"1/1/2030 4:00 AM,5",
			"1/1/2030 5:00 AM,6",
		].join("\n"),
	);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Load 6 values" }),
	);

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [1, 2, 3, 4, 5, 6] });
	expect(writes[0]?.description).toContain("Dates are read as month/day/year.");
});

test("a file holding the series' values already writes nothing and says Nothing changed", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openLoad("Open the p_max_pu series of ES1-solar");
	await choose(
		dialog,
		[
			"utc_time,pv",
			...LABELS.map((label, index) => `${label},${[0.5, 0.6, 0.7][index]}`),
		].join("\n"),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Load 3 values" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	expect(writes).toEqual([]);
});

test("a load the server reports as not created says Nothing changed", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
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
	const dialog = await openLoad("Open the p_max_pu series of ES1-solar");
	await choose(
		dialog,
		["utc_time,pv", ...LABELS.map((label) => `${label},1`)].join("\n"),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Load 3 values" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	expect(writes).toHaveLength(1);
});

test("a load not created at a newer version refreshes the network", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const reads: string[] = [];
	captureWrites(() => {
		server.events.on("request:start", ({ request }) => {
			if (request.method === "GET") {
				reads.push(new URL(request.url).pathname);
			}
		});
		return HttpResponse.json({
			version_id: "v-9",
			version_number: 9,
			title: "update series",
			created_at: "2026-10-11T08:00:00Z",
			created: false,
			changed: [],
			unchanged: [
				{ type: "generators", attribute: "p_max_pu", component: "ES1-solar" },
			],
		});
	});
	const dialog = await openLoad("Open the p_max_pu series of ES1-solar");
	await choose(
		dialog,
		["utc_time,pv", ...LABELS.map((label) => `${label},1`)].join("\n"),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Load 3 values" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	await waitFor(() =>
		expect(reads).toContain("/api/projects/Iberia%202035/networks/iberia-base"),
	);
});

test("a 412 offers to reload, and a load after it sends the version read then", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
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
	const dialog = await openLoad("Open the p_max_pu series of ES1-solar");
	expect(dialog.getByText("A series of 3 values")).toBeInTheDocument();
	await choose(
		dialog,
		["utc_time,pv", ...LABELS.map((label) => `${label},1`)].join("\n"),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Load 3 values" }));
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
	await userEvent.click(dialog.getByRole("button", { name: "Load 3 values" }));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(2));
	expect(writes.map(({ ifMatch }) => ifMatch)).toEqual(['"v-7"', '"v-8"']);
});

function dropOnDialog(file: File) {
	fireEvent.drop(screen.getByRole("dialog", { name: /^Load / }), {
		dataTransfer: drop(file),
	});
}

test("a file dropped anywhere on the dialog goes through the file field's extension check", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	dropOnDialog(new File(["x"], "solar.txt"));

	// Assert
	expect(await dialog.findByText("Choose a .csv file.")).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Load / })).toBeDisabled();

	// Act
	dropOnDialog(new File([THREE_HOURLY_2019], "solar.csv"));
	await act(async () => {});

	// Assert
	expect(await dialog.findByText("2 rows · 3 columns")).toBeInTheDocument();
	expect(dialog.queryByText("Choose a .csv file.")).not.toBeInTheDocument();
});

test("a file whose times are the network's timesteps shows no fit, and only the loaded series", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(
		dialog,
		["utc_time,pv", ...HOURS.map((hour, index) => `${hour},${index}`)].join(
			"\n",
		),
	);

	// Assert
	expect(
		dialog.queryByRole("region", { name: "Fit to the network's timesteps" }),
	).toBeNull();
	const chart = dialog.getByRole("img", { name: "The loaded series" });
	expect(chart).not.toHaveAttribute("data-markers");
	expect(within(dialog.getByRole("figure")).queryByText("File")).toBeNull();
	await userEvent.click(dialog.getByRole("button", { name: "Load 6 values" }));
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [0, 1, 2, 3, 4, 5] });
});

test("a file whose times fall between the network's timesteps keeps the fit and the file points", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	const halfPast = HOURS.map((hour) => hour.replace(":00", ":30"));

	// Act
	await choose(
		dialog,
		["utc_time,pv", ...halfPast.map((hour, index) => `${hour},${index}`)].join(
			"\n",
		),
	);

	// Assert
	expect(
		dialog.getByRole("region", { name: "Fit to the network's timesteps" }),
	).toBeInTheDocument();
});

test("a file with one extra row between timesteps keeps the fit", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	const rows = [...HOURS, "2030-01-01T05:30"];

	// Act
	await choose(
		dialog,
		["utc_time,pv", ...rows.map((hour, index) => `${hour},${index}`)].join(
			"\n",
		),
	);

	// Assert
	expect(
		dialog.getByRole("region", { name: "Fit to the network's timesteps" }),
	).toBeInTheDocument();
});

test("a lone numeric column with one value per timestep is read in timestep order", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const writes = captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(dialog, ["pv", "5", "4", "3", "2", "1", "0"].join("\n"));

	// Assert
	expect(dialog.getByText("6 rows · 1 column")).toBeInTheDocument();
	expect(
		dialog.getByText("No time column, so values were read in timestep order."),
	).toBeInTheDocument();
	expect(dialog.queryByLabelText("Time column")).not.toBeInTheDocument();
	await userEvent.click(dialog.getByRole("button", { name: "Load 6 values" }));
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [5, 4, 3, 2, 1, 0] });
	expect(writes[0]?.description).toContain("Loaded from solar.csv, column pv:");
	expect(writes[0]?.description).toContain(
		"No time column, so values were read in timestep order.",
	);
});

test("a lone column with the wrong number of rows is refused", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(dialog, ["pv", "5", "4", "3"].join("\n"));

	// Assert
	expect(
		await dialog.findByText("The file needs a time column and a value column."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Load / })).toBeDisabled();
});

test("the Load button sits in a footer that stays in view while the dialog scrolls", async () => {
	// Arrange
	arrangeSeries({ timesteps: HOURS });

	// Act
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Assert
	expect(
		dialog
			.getByRole("button", { name: /^Load / })
			.closest("[data-slot=dialog-footer]"),
	).toHaveClass("sticky", "-bottom-4");
});

test("the preview's y range fits the values in the visible window, not the whole file", async () => {
	// Arrange
	const hours = Array.from({ length: 120 }, (_, index) =>
		new Date(Date.UTC(2030, 0, 1, index)).toISOString().slice(0, 16),
	);
	arrangeSeries({ timesteps: hours });
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");

	// Act
	await choose(
		dialog,
		[
			"utc_time,pv",
			...hours.map(
				(hour, index) => `${hour},${index < 72 ? 1 + (index % 2) : 1000}`,
			),
		].join("\n"),
	);

	// Assert
	const chart = dialog.getByRole("img", { name: "The loaded series" });
	const [, high] = String(chart.dataset.yRange).split(",").map(Number);
	expect(high).toBeGreaterThan(2);
	expect(high).toBeLessThan(10);
});

test("a loaded file sends series_uploaded once, with the component type and no name", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeSeries({ version: "v-9", timesteps: HOURS });
	captureWrites();
	const dialog = await openLoad("Add series for p_max_pu of ES1-ccgt");
	await choose(dialog, THREE_HOURLY_2019);
	await pick(dialog, "Value column", "ES_south_pv");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Load 6 values" }));

	// Assert
	await screen.findByText("Loaded p_max_pu for ES1-ccgt.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("series_uploaded", {
		component_type: "generators",
	});
});

test("a load the server reports as not created sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	captureWrites(() =>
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
	const dialog = await openLoad("Open the p_max_pu series of ES1-solar");
	await choose(
		dialog,
		["utc_time,pv", ...LABELS.map((label) => `${label},1`)].join("\n"),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Load 3 values" }));

	// Assert
	await screen.findByText("Nothing changed.");
	expect(track).not.toHaveBeenCalled();
});
