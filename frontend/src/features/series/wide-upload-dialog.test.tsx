import { http } from "msw";
import { expect, test } from "vitest";
import { captureDownloads } from "#/test/download";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	arrangeSeries,
	capturePatches,
	openSheet,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";

const downloads = captureDownloads();

const SHEET = "Add a p_max_pu series for ES1-ccgt";

const HEADER = "timestep,ES1-solar [per unit],ES1-ccgt [per unit]";

async function openWideUpload(open?: ReturnType<typeof within>) {
	const sheet = open ?? (await openSheet(SHEET));
	await userEvent.click(
		await sheet.findByRole("button", { name: "Upload for all generators…" }),
	);
	return within(
		await screen.findByRole("dialog", {
			name: "Upload p_max_pu for every generator",
		}),
	);
}

async function choose(
	dialog: ReturnType<typeof within>,
	text: string,
	name = "wide.csv",
) {
	await userEvent.upload(
		dialog.getByLabelText("CSV file"),
		new File([text], name, { type: "text/csv" }),
	);
}

const save = (dialog: ReturnType<typeof within>) =>
	dialog.getByRole("button", { name: "Save as a new version" });

const csv = (...lines: string[]) => lines.join("\n");

test("the wide template heads a column per generator with its unit, under every axis label", async () => {
	// Arrange
	arrangeSeries();
	const sheet = await openSheet(SHEET);

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Download template" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /every Generator's p_max_pu/ }),
	);

	// Assert
	expect(downloads.map(({ fileName }) => fileName)).toEqual([
		"generators-p_max_pu-template.csv",
	]);
	expect(await downloads[0]?.text).toBe(
		[
			HEADER,
			"2030-01-01T00:00,,",
			"2030-01-01T01:00,,",
			"2030-01-01T02:00,,",
		].join("\r\n"),
	);
});

test("Download all saves every generator's values, a column left empty where a generator holds no series, and uploaded unchanged it saves nothing", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, "NaN", 0.3] });
	const patches = capturePatches();
	const sheet = await openSheet(SHEET);

	// Act
	await userEvent.click(
		await sheet.findByRole("button", { name: "Download all generators" }),
	);
	await waitFor(() => expect(downloads).toHaveLength(1));
	const text = (await downloads[0]?.text) ?? "";
	const dialog = await openWideUpload(sheet);
	await choose(dialog, text, "generators-p_max_pu.csv");
	await userEvent.click(save(dialog));

	// Assert
	expect(downloads[0]?.fileName).toBe("generators-p_max_pu.csv");
	expect(text).toBe(
		[
			HEADER,
			"2030-01-01T00:00,0.1,",
			"2030-01-01T01:00,NaN,",
			"2030-01-01T02:00,0.3,",
		].join("\r\n"),
	);
	expect(
		await screen.findByText(
			"Nothing to save: the file holds the p_max_pu of every generator already.",
		),
	).toBeInTheDocument();
	expect(patches).toEqual([]);
});

test("changed columns are saved as one PATCH with If-Match, a title counting them and the file named; an unchanged column is left out", async () => {
	// Arrange
	arrangeSeries({ version: "v-9" });
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	const dialog = await openWideUpload();

	// Act
	await choose(
		dialog,
		csv(
			"timestep,ES1-ccgt,ES1-solar",
			"2030-01-01T00:00,0.5,0.1",
			"2030-01-01T01:00,0.6,0.2",
			"2030-01-01T02:00,0.7,0.3",
		),
		"winter.csv",
	);
	const preview = within(await dialog.findByRole("table", { name: "Columns" }));
	expect(
		preview.getByRole("row", { name: /ES1-ccgt .* new series/ }),
	).toBeInTheDocument();
	expect(
		preview.getByRole("row", { name: /ES1-solar .* unchanged/ }),
	).toBeInTheDocument();
	await userEvent.click(save(dialog));

	// Assert
	expect(
		await screen.findByText("Uploaded p_max_pu for 1 generator."),
	).toBeInTheDocument();
	expect(patches).toEqual([
		{
			ifMatch: '"v-7"',
			title: "Upload p_max_pu for 1 generator",
			description: "Uploaded from winter.csv.",
			body: { generators: { p_max_pu: { "ES1-ccgt": [0.5, 0.6, 0.7] } } },
		},
	]);
});

test("the grid page's toolbar offers the wide template, Download all and Upload for all", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p_max_pu",
	});
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Download template" }),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Download all generators" }),
	);
	await waitFor(() => expect(downloads).toHaveLength(2));
	await userEvent.click(
		screen.getByRole("button", { name: "Upload for all generators…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Upload p_max_pu for every generator",
		}),
	);
	await choose(
		dialog,
		csv(
			"timestep,ES1-ccgt",
			"2030-01-01T00:00,0.5",
			"2030-01-01T01:00,0.6",
			"2030-01-01T02:00,0.7",
		),
	);
	await userEvent.click(save(dialog));

	// Assert
	expect(downloads.map(({ fileName }) => fileName)).toEqual([
		"generators-p_max_pu-template.csv",
		"generators-p_max_pu.csv",
	]);
	expect(await downloads[0]?.text).toBe(
		[
			HEADER,
			"2030-01-01T00:00,,",
			"2030-01-01T01:00,,",
			"2030-01-01T02:00,,",
		].join("\r\n"),
	);
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-ccgt": [0.5, 0.6, 0.7] } },
	});
});

test("a column naming a component the type does not hold is refused, and Save stays off", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const dialog = await openWideUpload();

	// Act
	await choose(
		dialog,
		csv(
			"timestep,ES1-solar,ES9-wind",
			"2030-01-01T00:00,0.5,1",
			"2030-01-01T01:00,0.6,1",
			"2030-01-01T02:00,0.7,1",
		),
	);

	// Assert
	expect(
		await dialog.findByText(
			"ES9-wind is not a generator of iberia-base. Each column after the timestep names one.",
		),
	).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();
});

test("gaps take one fill for the whole file, refused until chosen and named in the description", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	const dialog = await openWideUpload();
	await choose(
		dialog,
		csv(
			HEADER,
			"2030-01-01T00:00,0.4,",
			"2030-01-01T01:00,,0.5",
			"2030-01-01T02:00,0.6,",
		),
	);
	expect(
		await dialog.findByText("3 timesteps across 2 columns have no value"),
	).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Forward fill" }));
	expect(
		await dialog.findByText(
			"ES1-ccgt: No value comes before 2030-01-01T00:00, so forward fill cannot fill the first timestep. Back fill or a constant can.",
		),
	).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();
	await userEvent.click(dialog.getByRole("radio", { name: "Constant" }));
	await userEvent.clear(dialog.getByLabelText("Constant value"));
	await userEvent.type(dialog.getByLabelText("Constant value"), "0");
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toMatchObject({
		title: "Upload p_max_pu for 2 generators",
		description: "Uploaded from wide.csv; constant 0, 3 values filled.",
		body: {
			generators: {
				p_max_pu: { "ES1-solar": [0.4, 0, 0.6], "ES1-ccgt": [0, 0.5, 0] },
			},
		},
	});
});

test("a constant fill reads a decimal comma in a file delimited by semicolons", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	const dialog = await openWideUpload();
	await choose(
		dialog,
		csv(
			"timestep;ES1-solar [per unit];ES1-ccgt [per unit]",
			"2030-01-01T00:00;0,4;",
			"2030-01-01T01:00;;0,5",
			"2030-01-01T02:00;0,6;",
		),
	);
	await dialog.findByText("3 timesteps across 2 columns have no value");

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Constant" }));
	await userEvent.clear(dialog.getByLabelText("Constant value"));
	await userEvent.type(dialog.getByLabelText("Constant value"), "1,5");
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toMatchObject({
		body: {
			generators: {
				p_max_pu: { "ES1-solar": [0.4, 1.5, 0.6], "ES1-ccgt": [1.5, 0.5, 1.5] },
			},
		},
	});
});

test("rows off the axis are refused unless ignored, and the title counts them", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	const dialog = await openWideUpload();
	await choose(
		dialog,
		csv(
			"timestep,ES1-solar",
			"2030-01-01T00:00,1",
			"2030-01-01T01:00,1",
			"2030-01-01T02:00,1",
			"2031-01-01T00:00,1",
		),
	);
	await dialog.findByText("1 row names a timestep not on this network's axis");
	expect(save(dialog)).toBeDisabled();

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Ignore this row" }));
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toMatchObject({
		title: "Upload p_max_pu for 1 generator (1 row off the axis ignored)",
		description: "Uploaded from wide.csv; 1 row off the axis ignored.",
		body: { generators: { p_max_pu: { "ES1-solar": [1, 1, 1] } } },
	});
});

test("a network changed since the series were read offers Reload, keeping the file", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	capturePatches(() =>
		problemResponse(412, "precondition-failed", "The version moved on."),
	);
	const dialog = await openWideUpload();
	await choose(dialog, csv("timestep,ES1-solar", "2030-01-01T00:00,1"));
	await userEvent.click(dialog.getByRole("radio", { name: "Forward fill" }));

	// Act
	await userEvent.click(save(dialog));

	// Assert
	expect(
		await dialog.findByText("iberia-base changed since you opened it."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Reload" })).toBeInTheDocument();
});

test("a series read that fails is shown with Retry, and Retry lets a file be chosen", async () => {
	// Arrange
	arrangeSeries();
	let fail = true;
	server.use(
		http.get("*/projects/:project/networks/:name/series", () =>
			fail
				? problemResponse(503, "unavailable", "The warehouse is busy.")
				: undefined,
		),
	);
	const dialog = await openWideUpload();
	expect(
		await dialog.findByText("Could not read the series."),
	).toBeInTheDocument();
	expect(dialog.getByText("The warehouse is busy.")).toBeInTheDocument();

	// Act
	fail = false;
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await userEvent.click(dialog.getByRole("button", { name: "Retry" }));

	// Assert
	await waitFor(() => expect(dialog.getByLabelText("CSV file")).toBeEnabled());
	expect(
		dialog.queryByText("Could not read the series."),
	).not.toBeInTheDocument();
});

test("a file the browser cannot read asks for it again", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const dialog = await openWideUpload();
	const unreadable = new File(["x"], "wide.csv", { type: "text/csv" });
	unreadable.text = () =>
		Promise.reject(new DOMException("Moved", "NotReadableError"));
	await waitFor(() => expect(dialog.getByLabelText("CSV file")).toBeEnabled());

	// Act
	await userEvent.upload(dialog.getByLabelText("CSV file"), unreadable);

	// Assert
	expect(
		await dialog.findByText("Could not read the file. Choose it again."),
	).toBeInTheDocument();
});
