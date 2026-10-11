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
	await userEvent.click(sheet.getByRole("button", { name: "Upload CSV…" }));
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
