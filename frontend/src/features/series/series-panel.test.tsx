import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	readSeriesDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { screen, userEvent, waitFor, within } from "#/test/render";
import {
	answerUnchanged,
	arrangeSeries,
	capturePatches,
	LABELS,
	openSheet,
	serveSeries,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";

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

test("typing over a selected cell replaces its value without opening it first", async () => {
	// Arrange
	await openPanel();
	const user = userEvent.setup();
	await user.click(await cell(1));

	// Act
	await user.keyboard("75{Enter}");

	// Assert
	await waitFor(() =>
		expect(draftChanges()).toEqual({
			generators: { p_max_pu: { "ES1-solar": { "1": "75" } } },
		}),
	);
});

test("an edited cell reads formatted like a saved one, and invalid text reads as typed", async () => {
	// Arrange
	await openPanel([4000, 0.2, 0.3]);

	// Act
	await typeInto(1, "30000");
	await typeInto(2, "1e");

	// Assert
	expect(await cell(0)).toHaveTextContent("4,000");
	expect(await cell(1)).toHaveTextContent("30,000");
	expect(await cell(2)).toHaveTextContent("1e");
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

test("Set selected cells acts on the cell the arrow keys moved to, with no range selected, and Fill down waits for a second row", async () => {
	// Arrange
	const sheet = await openPanel();
	const user = userEvent.setup();
	await user.click(await cell(0));
	await user.keyboard("{ArrowDown}");
	expect(await sheet.findByText("1 cell selected")).toBeInTheDocument();
	expect(sheet.getByRole("button", { name: "Fill down" })).toBeDisabled();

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
			generators: { p_max_pu: { "ES1-solar": { "1": "0.9" } } },
		}),
	);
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

test("Ctrl+Z in the panel's grid undoes its series cells", async () => {
	// Arrange
	await openPanel();
	await typeInto(1, "0.5");
	await waitFor(() => expect(draftChanges()).toBeDefined());
	const user = userEvent.setup();
	await user.click(await cell(2));

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	await waitFor(() => expect(draftChanges()).toBeUndefined());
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

const WRITES = [
	["Load from CSV", "dialog", /^Load /],
	["Copy from another series", "dialog", "Copy from another series"],
	["Remove series", "alertdialog", "Remove the p_max_pu series of ES1-solar?"],
] as const;

test.each(WRITES)(
	"%s first asks about the series' unsaved cells, and Discard edits drops them and goes on",
	async (button, role, name) => {
		// Arrange
		const sheet = await openPanel();
		await typeInto(1, "0.5");
		await waitFor(() => expect(draftChanges()).toBeDefined());

		// Act
		await userEvent.click(sheet.getByRole("button", { name: button }));
		const ask = within(
			await screen.findByRole("alertdialog", {
				name: "Unsaved edits to ES1-solar",
			}),
		);
		expect(
			ask.getByText(/1 cell of p_max_pu is in the draft\./),
		).toBeInTheDocument();
		await userEvent.click(ask.getByRole("button", { name: "Discard edits" }));

		// Assert
		expect(await screen.findByRole(role, { name })).toBeInTheDocument();
		expect(draftChanges()).toBeUndefined();
	},
);

test("saving what is left after Discard edits never reads a type's series without naming components", async () => {
	// Arrange
	const reads: { attribute: string | null; components: string[] }[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			const query = new URL(request.url).searchParams;
			const attribute = query.get("attribute");
			const components = query.getAll("component");
			reads.push({ attribute, components });
			return HttpResponse.json({
				version_id: "v-7",
				timesteps: LABELS,
				series: {
					generators: {
						[attribute ?? ""]: Object.fromEntries(
							components.map((name) => [name, [1, 2, 3]]),
						),
					},
				},
			});
		}),
	);
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_set: { "ES1-ccgt": { 1: "9" } } } },
	});
	const sheet = await openPanel();
	await typeInto(1, "0.5");
	await userEvent.click(sheet.getByRole("button", { name: "Remove series" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Discard edits",
		}),
	);
	await userEvent.click(
		within(
			await screen.findByRole("alertdialog", {
				name: "Remove the p_max_pu series of ES1-solar?",
			}),
		).getByRole("button", { name: "Keep it" }),
	);
	await userEvent.click(sheet.getByRole("button", { name: "Done" }));
	reads.length = 0;

	// Act
	await userEvent.click(
		within(await screen.findByRole("region", { name: "Draft" })).getByRole(
			"button",
			{ name: "Save version…" },
		),
	);
	await userEvent.click(
		within(
			await screen.findByRole("dialog", {
				name: /^Save (a new version|the draft)$/,
			}),
		).getByRole("button", { name: "Save version" }),
	);

	// Assert
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	expect(reads.filter((read) => read.components.length === 0)).toEqual([]);
});

test("Cancel on the question keeps the cells and opens nothing", async () => {
	// Arrange
	const sheet = await openPanel();
	await typeInto(1, "0.5");
	await waitFor(() => expect(draftChanges()).toBeDefined());
	await userEvent.click(sheet.getByRole("button", { name: "Load from CSV" }));
	const ask = within(await screen.findByRole("alertdialog"));

	// Act
	await userEvent.click(ask.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(screen.queryByRole("dialog", { name: /^Load / })).toBeNull();
	expect(draftChanges()).toEqual({
		generators: { p_max_pu: { "ES1-solar": { "1": "0.5" } } },
	});
});

test("Save draft… writes the cells as one version with If-Match, then goes on", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.1, 0.2, 0.3], LABELS);
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await cell(0);
	await typeInto(1, "0.5");
	await waitFor(() => expect(draftChanges()).toBeDefined());
	await userEvent.click(
		sheet.getByRole("button", { name: "Copy from another series" }),
	);

	// Act
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Save draft…",
		}),
	);
	const save = within(
		await screen.findByRole("dialog", {
			name: /^Save (a new version|the draft)$/,
		}),
	);
	await userEvent.click(save.getByRole("button", { name: "Save version" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	).toBeInTheDocument();
	expect(patches).toHaveLength(1);
	expect(patches[0]?.ifMatch).toBe('"v-7"');
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } },
	});
	expect(draftChanges()).toBeUndefined();
});

test("another series' cells in the draft raise no question", async () => {
	// Arrange
	const sheet = await openPanel();
	await typeInto(1, "0.5");
	await waitFor(() => expect(draftChanges()).toBeDefined());
	await userEvent.click(sheet.getByRole("button", { name: "Done" }));
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Add series for p_max_pu of ES1-ccgt",
		}),
	);
	const other = within(await screen.findByRole("dialog"));

	// Act
	await userEvent.click(other.getByRole("button", { name: "Load from CSV" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: /^Load / }),
	).toBeInTheDocument();
	expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("a save of the sheet's draft the server finds unchanged says Nothing changed", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.1, 0.2, 0.3], LABELS);
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches(answerUnchanged());
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await cell(0);
	await typeInto(1, "0.5");
	await waitFor(() => expect(draftChanges()).toBeDefined());
	await userEvent.click(
		sheet.getByRole("button", { name: "Copy from another series" }),
	);

	// Act
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Save draft…",
		}),
	);
	await userEvent.click(
		within(
			await screen.findByRole("dialog", {
				name: /^Save (a new version|the draft)$/,
			}),
		).getByRole("button", { name: "Save version" }),
	);

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	expect(patches).toHaveLength(1);
	expect(draftChanges()).toBeUndefined();
});

function band() {
	return document.querySelector("[data-chart]")?.getAttribute("data-band");
}

const seconds = (row: number) => Date.parse(`${LABELS[row]}Z`) / 1000;

test("selected cells show their timesteps as a band on the chart, and a single focused cell shows one step", async () => {
	// Arrange
	const sheet = await openPanel();
	const user = userEvent.setup();
	await sheet.findByRole("img", { name: "p_max_pu of ES1-solar over time" });
	expect(band()).toBeNull();

	// Act
	await selectRows(user, 1);

	// Assert
	await waitFor(() => expect(band()).toBe(`${seconds(0)},${seconds(2)}`));

	// Act
	await user.click(await cell(2));

	// Assert
	await waitFor(() =>
		expect(band()).toBe(`${seconds(2)},${seconds(2) + 3600}`),
	);
});

test("Start from the static value fills every timestep of the draft with the component's value, then the panel edits it", async () => {
	// Arrange
	arrangeSeries();
	const writes = writesSent();
	const sheet = await openSheet("Add series for p_set of ES1-ccgt");

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Start from the static value" }),
	);

	// Assert
	await waitFor(() =>
		expect(draftChanges()).toEqual({
			generators: {
				p_set: { "ES1-ccgt": { "0": "300", "1": "300", "2": "300" } },
			},
		}),
	);
	for (const timestep of ["0", "1", "2"]) {
		expect(
			await screen.findByTestId(gridTestId.cell(timestep, "ES1-ccgt")),
		).toHaveTextContent("300");
	}
	expect(sheet.queryByText("No series held.")).toBeNull();
	expect(writes).toEqual([]);
});

test("Start from the static value is disabled while the network has no saved version to base a draft on", async () => {
	// Arrange
	arrangeSeries({ version: null });

	// Act
	const sheet = await openSheet("Add series for p_set of ES1-ccgt");

	// Assert
	expect(
		sheet.getByRole("button", { name: "Start from the static value" }),
	).toBeDisabled();
});

test("a field with no static value or default offers no start from the static value", async () => {
	// Arrange
	arrangeSeries();

	// Act
	const sheet = await openSheet("Add series for p_set of ES1-solar");

	// Assert
	expect(sheet.getByText("No series held.")).toBeInTheDocument();
	expect(
		sheet.queryByRole("button", { name: "Start from the static value" }),
	).toBeNull();
});

test("Escape in a cell's editor cancels the edit and keeps the panel open, and the next Escape closes it", async () => {
	// Arrange
	await openPanel();
	await userEvent.dblClick(await cell(1));
	const input = await screen.findByRole("textbox", {
		name: `ES1-solar at ${LABELS[1]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, "0.9");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(input).not.toBeInTheDocument());
	await new Promise((settled) => setTimeout(settled, 300));
	expect(screen.getByRole("dialog")).toBeInTheDocument();
	expect(await cell(1)).toHaveTextContent("0.2");
	expect(draftChanges()).toBeUndefined();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});
