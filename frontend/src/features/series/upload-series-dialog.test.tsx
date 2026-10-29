import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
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
import { assignColumn } from "./upload-series-dialog";

const SERIES =
	"*/projects/:project/networks/:name/series/generators/p_max_pu/:component";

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
				})
			);
		}),
	);
	return writes;
}

async function openUpload(sheetButton: string) {
	const sheet = await openSheet(sheetButton);
	if (sheetButton.startsWith("Open")) {
		await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	}
	await userEvent.click(sheet.getByRole("button", { name: "Load from CSV" }));
	return within(await screen.findByRole("dialog", { name: /^Upload / }));
}

async function choose(
	dialog: ReturnType<typeof within>,
	text: string,
	name = "solar.csv",
) {
	await userEvent.upload(
		dialog.getByLabelText("CSV file"),
		new File([text], name, { type: "text/csv" }),
	);
}

const save = (dialog: ReturnType<typeof within>) =>
	dialog.getByRole("button", { name: "Save as a new version" });

test("a file of the axis's length is previewed and saved with If-Match at the series' version, a title and the file named", async () => {
	// Arrange
	arrangeSeries({ version: "v-9" });
	serveSeries([0.5, 0.6, 0.7], LABELS, "v-7");
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");

	// Act
	await choose(
		dialog,
		"p_max_pu [per unit]\n0.1\nNaN\n0.3\n",
		"solar 2030.csv",
	);
	expect(
		await dialog.findByText("3 values, matches the time axis"),
	).toBeInTheDocument();
	expect(
		dialog.getByText(/header “p_max_pu \[per unit\]”/),
	).toBeInTheDocument();
	expect(stat(dialog, "Max")).toHaveTextContent("0.3");
	expect(stat(dialog, "NaN")).toHaveTextContent("1");
	expect(dialog.getByLabelText("Version title")).toHaveValue(
		"Upload p_max_pu for ES1-solar",
	);
	await userEvent.click(save(dialog));

	// Assert
	expect(
		await screen.findByText("Uploaded p_max_pu for ES1-solar."),
	).toBeInTheDocument();
	expect(writes).toEqual([
		{
			component: "ES1-solar",
			ifMatch: '"v-7"',
			title: "Upload p_max_pu for ES1-solar",
			description: "Uploaded from solar 2030.csv.",
			body: { values: [0.1, "NaN", 0.3] },
		},
	]);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: /^Upload / }),
		).not.toBeInTheDocument(),
	);
});

test("a field with no series takes If-Match from the network, and a blank title leaves the server's", async () => {
	// Arrange
	arrangeSeries({ version: "v-9" });
	const writes = captureWrites();
	const dialog = await openUpload("Add a p_max_pu series for ES1-ccgt");
	await choose(dialog, "1\n2\n3\n");
	await dialog.findByText("3 values, matches the time axis");

	// Act
	await userEvent.clear(dialog.getByLabelText("Version title"));
	await userEvent.clear(dialog.getByLabelText(/Description/));
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]).toEqual({
		component: "ES1-ccgt",
		ifMatch: '"v-9"',
		title: null,
		description: null,
		body: { values: [1, 2, 3] },
	});
});

test("a file of another length says by how much and leaves Save off", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");

	// Act
	await choose(dialog, "p_max_pu\n0.1\n0.2\n");

	// Assert
	expect(
		await dialog.findByText("2 values, the time axis has 3"),
	).toBeInTheDocument();
	expect(dialog.getByText(/This one is 1 short\./)).toBeInTheDocument();
	expect(
		dialog.getByText(
			/To match values by label instead, add a timestep column\./,
		),
	).toBeInTheDocument();
	expect(stat(dialog, "Length")).toHaveTextContent("2");
	expect(save(dialog)).toBeDisabled();
});

test("cells that hold no number are refused by row, and Save stays off", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");

	// Act
	await choose(dialog, "p_max_pu\n0.1\nn/a\n\n");

	// Assert
	expect(await dialog.findByText("Row 3 holds no number.")).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();
});

test("a header whose unit is not the field's warns, and the file can still be saved", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");

	// Act
	await choose(dialog, "p_max_pu [MW]\n1\n2\n3\n");

	// Assert
	expect(
		await dialog.findByText(
			"The header's unit is MW; p_max_pu is in per unit.",
		),
	).toBeInTheDocument();
	expect(save(dialog)).toBeEnabled();
});

test("a file holding the series already saves nothing", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, "NaN", 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, "0.5\nnan\n0.70\n");
	await dialog.findByText("3 values, matches the time axis");

	// Act
	await userEvent.click(save(dialog));

	// Assert
	expect(
		await screen.findByText(
			"Nothing to save: the file holds the p_max_pu series of ES1-solar already.",
		),
	).toBeInTheDocument();
	expect(writes).toEqual([]);
});

test("a 412 offers to reload, and a save after it sends the version read then", async () => {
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
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, "1\n2\n3\n");
	await dialog.findByText("3 values, matches the time axis");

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

test("a 422 shows the server's message and keeps the dialog open", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	captureWrites(() =>
		problemResponse(
			422,
			"validation-failed",
			"The series has 3 values; the time axis has 4.",
		),
	);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, "1\n2\n3\n");
	await dialog.findByText("3 values, matches the time axis");

	// Act
	await userEvent.click(save(dialog));

	// Assert
	expect(
		await dialog.findByText("The series has 3 values; the time axis has 4."),
	).toBeInTheDocument();
	expect(screen.getByRole("dialog", { name: /^Upload / })).toBeInTheDocument();
});

const GAPPED =
	"timestep,p_max_pu [per unit]\n2030-01-01T00:00,0.2\n2030-01-01T02:00,0.6\n";

test("a two-column file with a gap names it, refuses by default and leaves Save off", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");

	// Act
	await choose(dialog, GAPPED);

	// Assert
	expect(
		await dialog.findByText("2 rows matched by timestep"),
	).toBeInTheDocument();
	expect(
		dialog.getByText("1 timestep has no value: 2030-01-01T01:00"),
	).toBeInTheDocument();
	expect(dialog.getByRole("radio", { name: /^Refuse/ })).toBeChecked();
	expect(save(dialog)).toBeDisabled();
});

test("forward fill fills the gap, marks the row filled in the preview, and records the fill in the description", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, GAPPED, "solar by hour.csv");
	await dialog.findByText("2 rows matched by timestep");

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Forward fill" }));
	const preview = within(dialog.getByRole("table", { name: "Preview" }));
	expect(preview.getAllByRole("row").map((row) => row.textContent)).toEqual([
		"Rowtimestepp_max_pu",
		"22030-01-01T00:000.2",
		"—2030-01-01T01:000.2filled",
		"32030-01-01T02:000.6",
	]);
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]).toMatchObject({
		title: "Upload p_max_pu for ES1-solar",
		description:
			"Uploaded from solar by hour.csv; forward fill, 1 value filled.",
		body: { values: [0.2, 0.2, 0.6] },
	});
});

test.each([
	["Back fill", [0.2, 0.6, 0.6], "back fill"],
	["Linear interpolation", [0.2, 0.4, 0.6], "linear interpolation"],
])("%s sends the values it makes", async (name, values, words) => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, GAPPED);
	await dialog.findByText("2 rows matched by timestep");

	// Act
	await userEvent.click(dialog.getByRole("radio", { name }));
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values });
	expect(writes[0]?.description).toBe(
		`Uploaded from solar.csv; ${words}, 1 value filled.`,
	);
});

test("a constant fill sends the constant typed, and Save waits for a number", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, GAPPED);
	await dialog.findByText("2 rows matched by timestep");

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Constant" }));
	const constant = dialog.getByLabelText("Constant value");
	await userEvent.clear(constant);
	expect(
		dialog.getByText(
			"Enter a number for the constant: a value such as 0, NaN or Infinity.",
		),
	).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();
	await userEvent.type(constant, "0.9");
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [0.2, 0.9, 0.6] });
});

test("a constant fill reads a decimal comma in a file delimited by semicolons", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(
		dialog,
		"timestep;p_max_pu\n2030-01-01T00:00;0,2\n2030-01-01T02:00;0,6\n",
	);
	await dialog.findByText("2 rows matched by timestep");

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Constant" }));
	const constant = dialog.getByLabelText("Constant value");
	await userEvent.clear(constant);
	await userEvent.type(constant, "0,9");
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [0.2, 0.9, 0.6] });
});

test("a fill that cannot reach a gap at the end says why and leaves Save off", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, "2030-01-01T00:00,1\n2030-01-01T01:00,2\n");
	await dialog.findByText("2 rows matched by timestep");

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Back fill" }));

	// Assert
	expect(
		dialog.getByText(
			"No value comes after 2030-01-01T02:00, so back fill cannot fill the last timestep. Forward fill or a constant can.",
		),
	).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();
});

test("rows off the axis are listed and refused by default; ignored, the rest saves with the count in the title and description", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");

	// Act
	await choose(
		dialog,
		[
			"timestep,p_max_pu",
			"2029-12-31 22:00:00,9",
			"2029-12-31 23:00:00,9",
			"2030-01-01 00:00:00,1",
			"2030-01-01 01:00:00,2",
			"2030-01-01 02:00:00,3",
		].join("\n"),
	);
	expect(
		await dialog.findByText("2 rows name timesteps not on this network's axis"),
	).toBeInTheDocument();
	const listed = within(
		dialog.getByRole("list", { name: "Rows off the axis" }),
	);
	expect(
		listed.getAllByRole("listitem").map((item) => item.textContent),
	).toEqual(["row 22029-12-31 22:00:00", "row 32029-12-31 23:00:00"]);
	expect(dialog.getByText(/every timestep has a value/)).toBeInTheDocument();
	expect(dialog.getByRole("radio", { name: /^Refuse the file/ })).toBeChecked();
	expect(save(dialog)).toBeDisabled();
	await userEvent.click(
		dialog.getByRole("radio", { name: "Ignore these 2 rows" }),
	);
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]).toMatchObject({
		title: "Upload p_max_pu for ES1-solar (2 rows off the axis ignored)",
		description: "Uploaded from solar.csv; 2 rows off the axis ignored.",
		body: { values: [1, 2, 3] },
	});
});

test("a title edited by hand is kept when the choices change", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(
		dialog,
		"2029-12-31T23:00,9\n2030-01-01T00:00,1\n2030-01-01T01:00,2\n2030-01-01T02:00,3\n",
	);
	await dialog.findByText("1 row names a timestep not on this network's axis");

	// Act
	await userEvent.clear(dialog.getByLabelText("Version title"));
	await userEvent.type(
		dialog.getByLabelText("Version title"),
		"Spring profile",
	);
	await userEvent.click(dialog.getByRole("radio", { name: "Ignore this row" }));

	// Assert
	expect(dialog.getByLabelText("Version title")).toHaveValue("Spring profile");
	expect(dialog.getByLabelText(/Description/)).toHaveValue(
		"Uploaded from solar.csv; 1 row off the axis ignored.",
	);
});

test("a two-column header whose unit is not the field's warns too", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");

	// Act
	await choose(
		dialog,
		"timestep,p_max_pu [MW]\n2030-01-01T00:00,1\n2030-01-01T01:00,2\n2030-01-01T02:00,3\n",
	);

	// Assert
	expect(
		await dialog.findByText(
			"The header's unit is MW; p_max_pu is in per unit.",
		),
	).toBeInTheDocument();
	expect(save(dialog)).toBeEnabled();
});

const WIDE_SERIES =
	"id,timestep,p_max_pu [per unit],other,note\n1,2030-01-01T00:00,0.2,9,a\n2,2030-01-01T02:00,0.6,,b\n";

const columnHeader = (dialog: ReturnType<typeof within>, column: number) =>
	within(dialog.getByRole("table", { name: "File columns" })).getByRole(
		"button",
		{ name: new RegExp(`^Column ${column}\\b`) },
	);

async function pick(
	dialog: ReturnType<typeof within>,
	role: "Labels" | "Values",
	column: number,
) {
	await userEvent.click(dialog.getByRole("radio", { name: role }));
	await userEvent.click(columnHeader(dialog, column));
}

test("a five-column file reads the labels and values columns clicked, matching timesteps and filling gaps", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, WIDE_SERIES);
	await dialog.findByRole("table", { name: "File columns" });
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1: Labels");
	expect(columnHeader(dialog, 2)).toHaveAccessibleName("Column 2: Values");

	// Act
	await pick(dialog, "Labels", 2);
	await pick(dialog, "Values", 3);

	// Assert
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1");
	expect(columnHeader(dialog, 2)).toHaveAccessibleName("Column 2: Labels");
	expect(columnHeader(dialog, 3)).toHaveAccessibleName("Column 3: Values");
	expect(
		await dialog.findByText("2 rows matched by timestep"),
	).toBeInTheDocument();
	expect(
		dialog.getByText("1 timestep has no value: 2030-01-01T01:00"),
	).toBeInTheDocument();

	// Act
	await userEvent.click(dialog.getByRole("radio", { name: "Forward fill" }));
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]).toMatchObject({
		description: "Uploaded from solar.csv; forward fill, 1 value filled.",
		body: { values: [0.2, 0.2, 0.6] },
	});
});

test("with no labels column the values column clicked is read in axis order", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, "a,b,c\n1,0.1,x\n2,0.2,\n3,0.3,y\n");
	await dialog.findByRole("table", { name: "File columns" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "No labels" }));
	await pick(dialog, "Values", 2);

	// Assert
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1");
	expect(
		await dialog.findByText("3 values, matches the time axis"),
	).toBeInTheDocument();
	expect(dialog.getByText(/header “b”/)).toBeInTheDocument();

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [0.1, 0.2, 0.3] });
});

test("another file resets the columns to the first two, and a two-column file shows no preview", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, WIDE_SERIES);
	await dialog.findByRole("table", { name: "File columns" });
	await pick(dialog, "Labels", 2);
	await pick(dialog, "Values", 3);

	// Act
	await choose(dialog, WIDE_SERIES, "other.csv");

	// Assert
	await waitFor(() =>
		expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1: Labels"),
	);
	expect(columnHeader(dialog, 2)).toHaveAccessibleName("Column 2: Values");
	expect(columnHeader(dialog, 3)).toHaveAccessibleName("Column 3");

	// Act
	await choose(dialog, GAPPED, "two.csv");

	// Assert
	expect(
		await dialog.findByText("2 rows matched by timestep"),
	).toBeInTheDocument();
	expect(
		dialog.queryByRole("table", { name: "File columns" }),
	).not.toBeInTheDocument();
});

test("a headerless file of several columns delimited by semicolons reads its decimal commas", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(
		dialog,
		"2030-01-01T00:00;1,5;0,2\n2030-01-01T01:00;2,5;0,4\n2030-01-01T02:00;3,5;0,6\n",
	);
	await dialog.findByRole("table", { name: "File columns" });

	// Act
	await pick(dialog, "Values", 3);
	await dialog.findByText("3 rows matched by timestep");
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [0.2, 0.4, 0.6] });
});

test("Labels clicked on the values column leaves no values column, and Save off", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, WIDE_SERIES);
	await dialog.findByRole("table", { name: "File columns" });

	// Act
	await pick(dialog, "Labels", 2);

	// Assert
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1");
	expect(columnHeader(dialog, 2)).toHaveAccessibleName("Column 2: Labels");
	expect(
		dialog.getByText("Choose the values column: click its header."),
	).toBeInTheDocument();
	expect(save(dialog)).toBeDisabled();
});

test("Values clicked on the labels column reads that column in axis order", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const writes = captureWrites();
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, "a,b,c\n1,0.1,x\n2,0.2,\n3,0.3,y\n");
	await dialog.findByRole("table", { name: "File columns" });

	// Act
	await pick(dialog, "Values", 1);

	// Assert
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1: Values");
	expect(columnHeader(dialog, 2)).toHaveAccessibleName("Column 2");
	expect(
		await dialog.findByText("3 values, matches the time axis"),
	).toBeInTheDocument();
	expect(dialog.getByText(/header “a”/)).toBeInTheDocument();

	// Act
	await userEvent.click(save(dialog));

	// Assert
	await waitFor(() => expect(writes).toHaveLength(1));
	expect(writes[0]?.body).toEqual({ values: [1, 2, 3] });
});

test("No labels is off while no column is the labels, and on again once one is", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const dialog = await openUpload("Open the p_max_pu series of ES1-solar");
	await choose(dialog, WIDE_SERIES);
	await dialog.findByRole("table", { name: "File columns" });
	const noLabels = dialog.getByRole("button", { name: "No labels" });
	expect(noLabels).toBeEnabled();

	// Act
	await userEvent.click(noLabels);

	// Assert
	expect(noLabels).toBeDisabled();
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1");

	// Act
	await pick(dialog, "Labels", 3);

	// Assert
	expect(noLabels).toBeEnabled();
	expect(columnHeader(dialog, 3)).toHaveAccessibleName("Column 3: Labels");
});

test.each([
	["labels to a free column", "labels", 2, { labels: 2, values: 1 }],
	[
		"labels to the values column",
		"labels",
		1,
		{ labels: 1, values: undefined },
	],
	[
		"values to the labels column",
		"values",
		0,
		{ labels: undefined, values: 0 },
	],
	["values to a free column", "values", 3, { labels: 0, values: 3 }],
] as const)("assigning %s gives %j", (_, role, column, expected) => {
	// Act
	const columns = assignColumn({ labels: 0, values: 1 }, role, column);

	// Assert
	expect(columns).toEqual(expected);
});
