import { act } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { stubChartBox } from "#/test/canvas";
import { component, field, network } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { capturePatches, serveTypeSeries } from "#/test/series";
import { startUserpilot } from "#/test/usage-events";
import { ImportSheetDialog } from "./import-sheet-dialog";

let restoreBox = () => {};
afterEach(() => {
	restoreBox();
	vi.restoreAllMocks();
});

const FIELD = field("p_max_pu", {
	unit: "per unit",
	default: 1,
	series_support: "optional",
});

const HOURS = ["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"];

const NAMES = ["ES1-solar", "ES1-ccgt", "ES1-wind", "ES1-nuclear"];

function arrange(
	timesteps: string[] = HOURS,
	names: readonly string[] = NAMES,
	held: Record<string, number> = { "ES1-solar": 3, "ES1-wind": 3 },
	answer?: () => Response | undefined,
) {
	restoreBox = stubChartBox(600, 40);
	const reads = serveTypeSeries({});
	const patches = capturePatches(answer);
	renderWithQuery(
		<ImportSheetDialog
			network={network("Iberia 2035", "iberia-base", {
				version_id: "v-7",
				timesteps,
			})}
			type="generators"
			componentType="Generator"
			field={FIELD}
			components={names.map((name) => component("Generator", name))}
			held={held}
			version="v-7"
			open
			onOpenChange={() => {}}
		/>,
	);
	return { reads, patches };
}

async function choose(
	text: string,
	name = "sheet.csv",
	size?: number,
	unreadable = false,
) {
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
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
	return dialog;
}

const csv = (...lines: string[]) => lines.join("\n");

const SHEET = csv(
	"timestep,es1-SOLAR [per unit],ES1-ccgt,Hydro",
	"2030-01-01T00:00,0.1,0.5,9",
	"2030-01-01T01:00,0.2,0.6,9",
	"2030-01-01T02:00,0.3,0.7,9",
);

test("a file over the cap is refused in the import's own words", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await choose(SHEET, "sheet.csv", 50_000_001);

	// Assert
	expect(
		await dialog.findByText(
			"The file is over 50 MB, the most an import takes.",
		),
	).toBeInTheDocument();
});

test("a file the browser cannot read is refused with a message", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await choose(SHEET, "sheet.csv", undefined, true);

	// Assert
	expect(
		await dialog.findByText("The file could not be read."),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Import/ })).toBeDisabled();
});

test("columns are matched to generators by name, ignoring case, and each says what it will do", async () => {
	// Arrange
	arrange();

	// Act
	const dialog = await choose(SHEET);

	// Assert
	expect(await dialog.findByText("2 of 3 columns matched")).toBeInTheDocument();
	const columns = within(dialog.getByRole("list", { name: "Columns" }));
	expect(
		within(
			columns.getByRole("listitem", { name: "es1-SOLAR [per unit]" }),
		).getByText("Replaces its series"),
	).toBeInTheDocument();
	expect(
		within(columns.getByRole("listitem", { name: "ES1-ccgt" })).getByText(
			"New series",
		),
	).toBeInTheDocument();
	expect(
		within(columns.getByRole("listitem", { name: "Hydro" })).getByText(
			"No generator by this name",
		),
	).toBeInTheDocument();
	expect(
		dialog.getByText("1 new series · 1 replaced · 1 column not imported"),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: "Import 2 series" })).toBeEnabled();
});

test("two columns with the same header are both offered as the time column, and the second can be picked", async () => {
	// Arrange
	const logged = vi.spyOn(console, "error");
	arrange();
	const dialog = await choose(
		csv(
			"ES1-solar,ES1-solar,ES1-wind",
			"2030-01-01T00:00,2030-01-01T00:00,0.1",
			"2030-01-01T01:00,2030-01-01T01:00,0.2",
			"2030-01-01T02:00,2030-01-01T02:00,0.3",
		),
	);

	// Act
	await userEvent.click(dialog.getByLabelText("Time column"));
	const options = await screen.findAllByRole("option", { name: "ES1-solar" });
	await userEvent.click(options[1] as HTMLElement);

	// Assert
	expect(options).toHaveLength(2);
	expect(logged).not.toHaveBeenCalled();
	expect(
		within(dialog.getByRole("list", { name: "Columns" })).getAllByRole(
			"listitem",
		),
	).toHaveLength(2);
	expect(dialog.getByLabelText("Time column")).toHaveTextContent("ES1-solar");
});

test("a column can be pointed at another generator or not imported, and a generator no column reaches is named", async () => {
	// Arrange
	arrange();
	const dialog = await choose(SHEET);
	const columns = within(await dialog.findByRole("list", { name: "Columns" }));

	// Act
	await userEvent.click(columns.getByLabelText("Hydro goes to"));
	await userEvent.click(
		await screen.findByRole("option", { name: "ES1-wind" }),
	);
	await userEvent.click(columns.getByLabelText("ES1-ccgt goes to"));
	await userEvent.click(
		await screen.findByRole("option", { name: "Not imported" }),
	);

	// Assert
	expect(
		within(columns.getByRole("listitem", { name: "Hydro" })).getByText(
			"Replaces its series",
		),
	).toBeInTheDocument();
	expect(
		dialog.getByText("2 replaced · 1 column not imported"),
	).toBeInTheDocument();
	expect(
		dialog.getByText(
			"ES1-ccgt and ES1-nuclear get no column and keep what they hold.",
		),
	).toBeInTheDocument();
});

test("a downloaded template's untouched columns are left out, and the filled ones import", async () => {
	// Arrange
	const { patches } = arrange();
	const dialog = await choose(
		csv(
			"timestep,ES1-solar [per unit],ES1-ccgt [per unit],ES1-nuclear [per unit]",
			"2030-01-01T00:00,0.1,,",
			"2030-01-01T01:00,0.2,,",
			"2030-01-01T02:00,0.3,,",
		),
	);
	const columns = within(await dialog.findByRole("list", { name: "Columns" }));
	expect(
		within(
			columns.getByRole("listitem", { name: "ES1-ccgt [per unit]" }),
		).getByText("Empty"),
	).toBeInTheDocument();
	expect(
		dialog.getByText("ES1-wind gets no column and keeps what it holds."),
	).toBeInTheDocument();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 series" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.2, 0.3] } },
	});
});

test("a column pointed at a generator by hand counts as matched, and one refused as a duplicate does not", async () => {
	// Arrange
	arrange();
	const dialog = await choose(SHEET);
	const columns = within(await dialog.findByRole("list", { name: "Columns" }));
	expect(await dialog.findByText("2 of 3 columns matched")).toBeInTheDocument();

	// Act
	await userEvent.click(columns.getByLabelText("Hydro goes to"));
	await userEvent.click(
		await screen.findByRole("option", { name: "ES1-ccgt" }),
	);

	// Assert
	expect(dialog.getByText("2 of 3 columns matched")).toBeInTheDocument();

	// Act
	await userEvent.click(columns.getByLabelText("Hydro goes to"));
	await userEvent.click(
		await screen.findByRole("option", { name: "ES1-wind" }),
	);

	// Assert
	expect(dialog.getByText("3 of 3 columns matched")).toBeInTheDocument();
});

test("a column refused for its data does not count as matched", async () => {
	// Arrange
	arrange();
	const bad = csv(
		"timestep,es1-SOLAR [per unit],ES1-ccgt,Hydro",
		"2030-01-01T00:00,0.1,x,9",
		"2030-01-01T01:00,0.2,x,9",
		"2030-01-01T02:00,0.3,x,9",
	);

	// Act
	const dialog = await choose(bad);

	// Assert
	expect(await dialog.findByText("1 of 3 columns matched")).toBeInTheDocument();
});

test("the import is one PATCH, one titled version, planned without reading any held series", async () => {
	// Arrange
	const { reads, patches } = arrange();
	const dialog = await choose(SHEET, "winter.csv");
	await dialog.findByRole("list", { name: "Columns" });

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 series" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toMatchObject({
		ifMatch: '"v-7"',
		title: "Import p_max_pu for 2 generators",
		body: {
			generators: {
				p_max_pu: {
					"ES1-solar": [0.1, 0.2, 0.3],
					"ES1-ccgt": [0.5, 0.6, 0.7],
				},
			},
		},
	});
	expect(patches[0]?.description).toContain("Imported from winter.csv");
	expect(reads).toEqual([]);
});

test("a sheet that would write over 20 million values is refused before anything is sent", async () => {
	// Arrange
	const axis = Array.from({ length: 100_000 }, (_, index) => {
		const at = new Date(Date.UTC(2030, 0, 1, index));
		return at.toISOString().slice(0, 16);
	});
	const names = Array.from({ length: 201 }, (_, index) => `G${index}`);
	const { reads, patches } = arrange(axis, names, {});
	const sheet = csv(
		`timestep,${names.join(",")}`,
		`${axis[0]},${names.map(() => "1").join(",")}`,
	);

	// Act
	const dialog = await choose(sheet);

	// Assert
	expect(
		await dialog.findByText(
			"This would write 20,100,000 values, over the limit of 20,000,000. Leave some columns out.",
		),
	).toBeInTheDocument();
	expect(dialog.getByRole("button", { name: /^Import/ })).toBeDisabled();
	expect(patches).toEqual([]);
	expect(reads).toEqual([]);
});

test("a server refusal is shown and keeps the dialog open", async () => {
	// Arrange
	const { patches } = arrange(HOURS, NAMES, { "ES1-solar": 3 }, () =>
		problemResponse(422, "validation-error", "p_max_pu is bad."),
	);
	const dialog = await choose(SHEET);
	await dialog.findByRole("list", { name: "Columns" });

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 series" }),
	);

	// Assert
	expect(await dialog.findByText("p_max_pu is bad.")).toBeInTheDocument();
	expect(patches).toHaveLength(1);
	expect(dialog.getByRole("button", { name: "Import 2 series" })).toBeEnabled();
});

test("an imported sheet sends series_uploaded once, with the component type and no name", async () => {
	// Arrange
	const track = startUserpilot();
	arrange();
	const dialog = await choose(SHEET, "winter.csv");
	await dialog.findByRole("list", { name: "Columns" });

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 series" }),
	);

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("series_uploaded", {
		component_type: "generators",
	});
});

test("a file with two header rows, region then technology, is matched by the two joined with a space", async () => {
	// Arrange
	const { patches } = arrange(HOURS, ["VIC wind", "VIC solar", "SA wind"], {});
	const dialog = await choose(
		csv(
			"snapshot,VIC,VIC,SA",
			",wind,solar,wind",
			"2030-01-01T00:00,0.1,0.5,0.9",
			"2030-01-01T01:00,0.2,0.6,0.8",
			"2030-01-01T02:00,0.3,0.7,0.7",
		),
	);

	// Act
	expect(await dialog.findByText("3 of 3 columns matched")).toBeInTheDocument();
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 series" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: {
			p_max_pu: {
				"VIC wind": [0.1, 0.2, 0.3],
				"VIC solar": [0.5, 0.6, 0.7],
				"SA wind": [0.9, 0.8, 0.7],
			},
		},
	});
});

test.each([
	["an unnamed index", [",VIC,VIC", ",wind,solar", "snapshot,,"]],
	["named column levels", ["bus,VIC,VIC", "tech,wind,solar", "snapshot,,"]],
])(
	"a pandas frame with two column levels and %s, whose index name is its own row, is read as two header rows",
	async (_, header) => {
		// Arrange
		const { patches } = arrange(HOURS, ["VIC wind", "VIC solar"], {});
		const dialog = await choose(
			csv(
				...header,
				"2030-01-01 00:00,0.1,0.5",
				"2030-01-01 01:00,0.2,0.6",
				"2030-01-01 02:00,0.3,0.7",
			),
		);

		// Act
		expect(
			await dialog.findByText("2 of 2 columns matched"),
		).toBeInTheDocument();
		await userEvent.click(
			dialog.getByRole("button", { name: "Import 2 series" }),
		);

		// Assert
		await waitFor(() => expect(patches).toHaveLength(1));
		expect(patches[0]?.body).toEqual({
			generators: {
				p_max_pu: {
					"VIC wind": [0.1, 0.2, 0.3],
					"VIC solar": [0.5, 0.6, 0.7],
				},
			},
		});
	},
);

test("a two-header file whose first data row has a single label cell keeps that row", async () => {
	// Arrange
	arrange(HOURS, ["VIC wind", "VIC solar"], {});

	// Act
	const dialog = await choose(
		csv(
			",VIC,VIC",
			",wind,solar",
			"first,,",
			"second,0.1,0.5",
			"third,0.2,0.6",
		),
	);

	// Assert
	expect(await dialog.findByText("3 rows · 3 columns")).toBeInTheDocument();
});

test("a region merged over several columns in the first header row heads each of them", async () => {
	// Arrange
	const { patches } = arrange(HOURS, ["VIC wind", "VIC solar", "SA wind"], {});
	const dialog = await choose(
		csv(
			",VIC,,SA",
			",wind,solar,wind",
			"2030-01-01T00:00,0.1,0.5,0.9",
			"2030-01-01T01:00,0.2,0.6,0.8",
			"2030-01-01T02:00,0.3,0.7,0.7",
		),
	);

	// Act
	expect(await dialog.findByText("3 of 3 columns matched")).toBeInTheDocument();
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 series" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: {
			p_max_pu: {
				"VIC wind": [0.1, 0.2, 0.3],
				"VIC solar": [0.5, 0.6, 0.7],
				"SA wind": [0.9, 0.8, 0.7],
			},
		},
	});
});
