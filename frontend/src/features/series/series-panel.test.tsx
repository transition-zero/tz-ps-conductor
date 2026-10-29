import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { arrangeSeries, LABELS, openSheet, serveSeries } from "#/test/series";
import { server } from "#/test/server";
import { readSeriesDraft } from "./series-draft-store";

const cell = (row: number) =>
	screen.findByTestId(gridTestId.cell(String(row), "ES1-solar"));

const draftChanges = () =>
	readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.changes;

function writesSent() {
	const writes: string[] = [];
	server.events.on("request:start", ({ request }) => {
		if (request.method !== "GET") {
			writes.push(request.method);
		}
	});
	return writes;
}

async function openPanel(values = [0.1, 0.2, 0.3]) {
	arrangeSeries();
	serveSeries(values, LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await cell(0);
	return sheet;
}

async function typeInto(row: number, text: string) {
	await userEvent.dblClick(await cell(row));
	const input = await screen.findByRole("textbox", {
		name: `ES1-solar at ${LABELS[row]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

async function selectRows(
	user: ReturnType<typeof userEvent.setup>,
	to: number,
) {
	await user.click(await cell(0));
	await user.keyboard("{Shift>}");
	await user.click(await cell(to));
	await user.keyboard("{/Shift}");
}

test("while the series loads the panel says how many values it is waiting for, then shows the chart and grid", async () => {
	// Arrange
	arrangeSeries();
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			async () => {
				await delay(150);
				return HttpResponse.json({
					version_id: "v-7",
					timesteps: LABELS,
					values: [0.1, 0.2, 0.3],
				});
			},
		),
	);

	// Act
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Assert
	expect(await sheet.findByRole("status")).toHaveTextContent(
		"Loading 3 values…",
	);
	expect(sheet.queryByRole("img", { name: /over time$/ })).toBeNull();
	expect(await cell(1)).toHaveTextContent("0.2");
	expect(sheet.queryByRole("status")).toBeNull();
	expect(
		await sheet.findByRole("img", { name: "p_max_pu of ES1-solar over time" }),
	).toBeInTheDocument();
});

test("typing into a cell changes the series draft and writes nothing to the network", async () => {
	// Arrange
	const writes = writesSent();
	await openPanel();

	// Act
	await typeInto(1, "0.5");

	// Assert
	await waitFor(() => expect(draftChanges()).toBeDefined());
	expect(draftChanges()).toEqual({
		generators: { p_max_pu: { "ES1-solar": { "1": "0.5" } } },
	});
	expect(await cell(1)).toHaveTextContent("0.5");
	expect(writes).toEqual([]);
});

test("Set selected cells writes one value into every selected cell, as draft cells only", async () => {
	// Arrange
	const writes = writesSent();
	const sheet = await openPanel();
	const user = userEvent.setup();
	await selectRows(user, 1);
	expect(await sheet.findByText("2 cells selected")).toBeInTheDocument();

	// Act
	await user.click(sheet.getByRole("button", { name: "Set selected cells" }));
	const box = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	await user.type(box.getByRole("textbox", { name: "Value" }), "0.9");
	await user.click(box.getByRole("button", { name: "Set" }));

	// Assert
	await waitFor(() =>
		expect(draftChanges()).toEqual({
			generators: { p_max_pu: { "ES1-solar": { "0": "0.9", "1": "0.9" } } },
		}),
	);
	expect(await cell(2)).toHaveTextContent("0.3");
	expect(writes).toEqual([]);
});

test("Fill down copies the first selected cell into the rest, as draft cells only", async () => {
	// Arrange
	const writes = writesSent();
	const sheet = await openPanel();
	const user = userEvent.setup();
	await selectRows(user, 2);

	// Act
	await user.click(sheet.getByRole("button", { name: "Fill down" }));

	// Assert
	await waitFor(() =>
		expect(draftChanges()).toEqual({
			generators: { p_max_pu: { "ES1-solar": { "1": "0.1", "2": "0.1" } } },
		}),
	);
	expect(writes).toEqual([]);
});

test("Undo takes back the last edit, leaving the draft as it was", async () => {
	// Arrange
	const sheet = await openPanel();
	await typeInto(0, "0.7");
	await waitFor(() => expect(draftChanges()).toBeDefined());
	await typeInto(1, "0.8");
	await waitFor(() =>
		expect(draftChanges()?.generators?.p_max_pu?.["ES1-solar"]).toEqual({
			"0": "0.7",
			"1": "0.8",
		}),
	);

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(() =>
		expect(draftChanges()?.generators?.p_max_pu?.["ES1-solar"]).toEqual({
			"0": "0.7",
		}),
	);
	expect(await cell(1)).toHaveTextContent("0.2");
});

test("a cell that is not a number is marked on the cell and counted", async () => {
	// Arrange
	const sheet = await openPanel();

	// Act
	await typeInto(1, "0,5");

	// Assert
	expect(await cell(1)).toHaveTextContent("0,5");
	expect(within(await cell(1)).getByText("0,5")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(await sheet.findByRole("alert")).toHaveTextContent(
		"1 cell is not a number",
	);
});

test("the chart and statistics follow the edited cells", async () => {
	// Arrange
	const sheet = await openPanel([0.1, 0.2, 0.3]);

	// Act
	await typeInto(1, "0.9");

	// Assert
	await waitFor(() =>
		expect(
			sheet.getByText("Max", { selector: "dt" }).nextElementSibling,
		).toHaveTextContent("0.9"),
	);
});
