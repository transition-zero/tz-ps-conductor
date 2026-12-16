import { getGetComponentReferrersMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, describe, expect, test } from "vitest";
import { useTypeList } from "@/features/components/use-type-list";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { cellOf, checkboxOf, findCellOf } from "@/test/grid-rows";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("committable", { value_type: "bool", default: false, rank: 4 }),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{ component_type: "Generator", name: "Z2 wind", bus: "Z2", p_nom: 900 },
	{ component_type: "Generator", name: "Z3 solar", bus: "Z3", p_nom: 300 },
] as ComponentBody[];

const GENERATORS_ONLY = { component_type: "generators" };

// Past the settle time, after which a burst of edits is sent.
const SETTLED = { timeout: 3000 };

beforeEach(() => {
	localStorage.clear();
	useTypeList.setState({ hidden: false, advanced: false });
	arrange({
		fields: { generators: FIELDS, buses: [] },
		rows: { generators: GENERATORS, buses: [] },
	});
});

async function open(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await findCellOf("Z1 gas", "name");
	return rendered;
}

const sent = (track: ReturnType<typeof startUserpilot>, event: string) =>
	track.mock.calls.filter(([name]) => name === event).map(([, each]) => each);

async function moreWaysTo(item: string) {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

async function rangeMenu(row: string, column: string) {
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cellOf(row, column),
	});
	return within(await screen.findByRole("menu"));
}

// `p_nom` is shown as "P nom".
async function editPower(row: string, text: string) {
	await userEvent.dblClick(cellOf(row, "p_nom"));
	const input = await screen.findByRole("textbox", {
		name: `P nom of ${row}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

async function setText(
	panel: ReturnType<typeof within>,
	label: string,
	text: string,
) {
	const input = panel.getByLabelText(label, {
		exact: false,
		selector: "input",
	});
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

describe("components_added", () => {
	test.each([
		[
			"the Add button",
			"toolbar",
			() =>
				userEvent.click(screen.getByRole("button", { name: "Add generator" })),
		],
		["the Add menu", "menu", () => moreWaysTo("Add a row")],
		[
			"the row under the table",
			"footer",
			() =>
				userEvent.click(
					screen.getByRole("button", { name: "Add a generator" }),
				),
		],
	])("a row added from %s is sent from %s", async (_, from, add) => {
		// Arrange
		const track = startUserpilot();
		await open();

		// Act
		await add();

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_added", {
					via: "row",
					grid: "components",
					from,
					component_type: "generators",
					count: 1,
				}),
			SETTLED,
		);
	});

	test("an add in the panel is sent with its count, and switches how Add works", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await moreWaysTo("Add in a panel…");
		const panel = within(
			await screen.findByRole("form", { name: "Add generators" }),
		);
		await setText(panel, "Name", "G1");
		await userEvent.click(
			panel.getByRole("button", { name: "Add another name" }),
		);
		await setText(panel, "bus", "Z1");

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: "Add 2 generators to draft" }),
		);

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_added", {
					via: "panel",
					grid: "components",
					from: "menu",
					component_type: "generators",
					count: 2,
				}),
			SETTLED,
		);
		expect(track).toHaveBeenCalledWith("add_method_switched", {
			method: "panel",
		});
	});

	test("Duplicate… is sent as a duplicate", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(
			(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
				name: "Duplicate…",
			}),
		);
		const panel = within(
			await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
		);
		await setText(panel, "Name", "Z1 gas copy");

		// Act
		await userEvent.click(panel.getByRole("button", { name: /to draft$/ }));

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_added", {
					via: "duplicate",
					grid: "components",
					component_type: "generators",
					count: 1,
				}),
			SETTLED,
		);
	});

	test("Import CSV… sends the rows it added and the cells it changed", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await moreWaysTo("Import CSV…");
		const dialog = within(
			await screen.findByRole("dialog", { name: "Import generators" }),
		);
		const input =
			document.querySelector<HTMLInputElement>('input[type="file"]');
		if (input === null) throw new Error("No file input");
		await userEvent.upload(
			input,
			new File(["name,bus,p_nom\nZ1 gas,Z1,1800\nNew A,Z1,500\n"], "gen.csv", {
				type: "text/csv",
			}),
		);

		// Act
		await userEvent.click(
			await dialog.findByRole("button", { name: "Import 2 generators" }),
		);

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_added", {
					via: "csv_import",
					grid: "components",
					component_type: "generators",
					count: 1,
				}),
			SETTLED,
		);
		expect(track).toHaveBeenCalledWith("components_edited", {
			via: "csv_import",
			grid: "components",
			component_type: "generators",
			cells: 1,
		});
	});
});

describe("components_edited", () => {
	test("a cell typed in the grid is sent from the grid", async () => {
		// Arrange
		const track = startUserpilot();
		await open();

		// Act
		await editPower("Z1 gas", "1700");

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_edited", {
					via: "grid_cell",
					grid: "components",
					component_type: "generators",
					cells: 1,
				}),
			SETTLED,
		);
	});

	test("a cell left as it was sends nothing", async () => {
		// Arrange
		const track = startUserpilot();
		await open();

		// Act
		await editPower("Z1 gas", "1600");

		// Assert
		await new Promise((resolve) => setTimeout(resolve, 1500));
		expect(sent(track, "components_edited")).toEqual([]);
	});

	test("Delete on a range is sent as a clear, with the cells it cleared", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(cellOf("Z1 gas", "p_nom"));
		await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		await userEvent.keyboard("{Delete}");

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_edited", {
					via: "clear",
					grid: "components",
					component_type: "generators",
					cells: 2,
				}),
			SETTLED,
		);
	});

	test("Set selected cells… is sent with the cells it set", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(cellOf("Z1 gas", "p_nom"));
		await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
		await userEvent.click(
			(await rangeMenu("Z2 wind", "p_nom")).getByRole("menuitem", {
				name: "Set selected cells…",
			}),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: "Set selected cells" }),
		);
		await userEvent.type(dialog.getByRole("textbox", { name: "P nom" }), "12");

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Set" }));

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_edited", {
					via: "set_cells",
					grid: "components",
					component_type: "generators",
					cells: 3,
				}),
			SETTLED,
		);
	});

	test("Space on a true/false range is sent as a tick", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(cellOf("Z1 gas", "committable"));
		await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		await userEvent.keyboard(" ");

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_edited", {
					via: "tick",
					grid: "components",
					component_type: "generators",
					cells: 2,
				}),
			SETTLED,
		);
	});

	test("Fill down is sent with the cells it filled", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(cellOf("Z1 gas", "p_nom"));
		await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

		// Act
		await userEvent.keyboard("{Control>}d{/Control}");

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_edited", {
					via: "fill_down",
					grid: "components",
					component_type: "generators",
					cells: 2,
				}),
			SETTLED,
		);
	});

	test("a paste is sent with the cells it wrote", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(cellOf("Z2 wind", "p_nom"));

		// Act
		await userEvent.paste("1\n2");

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_edited", {
					via: "paste",
					grid: "components",
					component_type: "generators",
					cells: 2,
				}),
			SETTLED,
		);
	});

	test("Apply in the panel is sent from the panel, and a new name as a rename", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(
			(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
				name: "Edit…",
			}),
		);
		const panel = within(await screen.findByRole("form", { name: "Z1 gas" }));
		await setText(panel, "p_nom", "2000");
		await setText(panel, "Name", "Z1 gas A");

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: "Apply to draft" }),
		);

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_edited", {
					via: "panel",
					grid: "components",
					component_type: "generators",
					cells: 1,
				}),
			SETTLED,
		);
		expect(track).toHaveBeenCalledWith("components_renamed", {
			...GENERATORS_ONLY,
			grid: "components",
		});
	});
});

test("a name typed in the grid sends components_renamed with its table", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	await userEvent.dblClick(cellOf("Z1 gas", "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);

	// Act
	await userEvent.type(input, "Z1 gas A{Enter}");

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("components_renamed", {
			...GENERATORS_ONLY,
			grid: "components",
		}),
	);
});

test("a confirmed delete sends components_removed with the rows chosen", async () => {
	// Arrange
	server.use(
		getGetComponentReferrersMockHandler({
			version_id: "v7",
			required: [],
			cascade: [],
			advisory: [],
		}),
	);
	const track = startUserpilot();
	await open();
	await userEvent.click(checkboxOf("Z1 gas"));
	await userEvent.click(checkboxOf("Z2 wind"));
	await userEvent.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Delete" },
		),
	);

	// Act
	await userEvent.click(
		within(await screen.findByRole("dialog", { name: /^Delete/ })).getByRole(
			"button",
			{ name: /^Delete \d+ components?$/ },
		),
	);

	// Assert
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("components_removed", {
				component_type: "generators",
				count: 2,
			}),
		SETTLED,
	);
});

describe("edit_undone", () => {
	test("Undo last edit sends edit_undone from the button", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await editPower("Z1 gas", "1700");

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Undo last edit" }),
		);

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("edit_undone", {
					via: "undo_button",
					count: 1,
				}),
			SETTLED,
		);
	});

	test("Ctrl+Z sends edit_undone from the shortcut", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await editPower("Z1 gas", "1700");
		await userEvent.click(cellOf("Z3 solar", "p_nom"));

		// Act
		await userEvent.keyboard("{Control>}z{/Control}");

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("edit_undone", {
					via: "undo_shortcut",
					count: 1,
				}),
			SETTLED,
		);
	});

	test("Revert in the range menu sends the cells it reverted", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await editPower("Z1 gas", "1700");
		await waitFor(() =>
			expect(cellOf("Z1 gas", "p_nom")).toHaveTextContent("1,700"),
		);

		// Act
		await userEvent.click(
			(await rangeMenu("Z1 gas", "p_nom")).getByRole("menuitem", {
				name: "Revert 1 cell",
			}),
		);

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("edit_undone", {
					via: "revert_cells",
					count: 1,
				}),
			SETTLED,
		);
	});

	test("Restore row sends edit_undone for the row", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v7",
			entries: [
				{
					op: "delete",
					type: "generators",
					name: "Z1 gas",
					cascade: false,
					referrers: [],
				},
			],
			series: {},
		});
		const track = startUserpilot();
		await open();

		// Act
		await userEvent.click(
			(await rangeMenu("Z1 gas", "name")).getByRole("menuitem", {
				name: "Restore row",
			}),
		);

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("edit_undone", {
					via: "revert_row",
					count: 1,
				}),
			SETTLED,
		);
	});

	test("Undo import in the import's toast sends edit_undone from it", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await moreWaysTo("Import CSV…");
		const dialog = within(
			await screen.findByRole("dialog", { name: "Import generators" }),
		);
		const input =
			document.querySelector<HTMLInputElement>('input[type="file"]');
		if (input === null) throw new Error("No file input");
		await userEvent.upload(
			input,
			new File(["name,bus\nNew A,Z1\n"], "gen.csv", { type: "text/csv" }),
		);
		await userEvent.click(
			await dialog.findByRole("button", { name: "Import 1 generator" }),
		);

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Undo import" }),
		);

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("edit_undone", {
					via: "undo_import",
					count: 1,
				}),
			SETTLED,
		);
	});

	test("Undo in a range write's toast sends edit_undone from the toast", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(cellOf("Z1 gas", "p_nom"));
		await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
		await userEvent.keyboard("{Control>}d{/Control}");

		// Act
		await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("edit_undone", {
					via: "undo_toast",
					count: 1,
				}),
			SETTLED,
		);
	});
});

describe("component_type_opened", () => {
	const list = () =>
		within(screen.getByRole("navigation", { name: "Component types" }));

	test("a type picked in the list is sent from the list", async () => {
		// Arrange
		const track = startUserpilot();
		await open();

		// Act
		await userEvent.click(list().getByRole("link", { name: /^Buses/ }));

		// Assert
		expect(track).toHaveBeenCalledWith("component_type_opened", {
			component_type: "buses",
			advanced: "no",
			via: "type_list",
		});
	});

	test("an advanced type shown by the list's toggle is sent as advanced", async () => {
		// Arrange
		const track = startUserpilot();
		await open();

		// Act
		await userEvent.click(
			list().getByRole("button", { name: "Show advanced types" }),
		);
		await userEvent.click(list().getByRole("link", { name: /^Processes/ }));

		// Assert
		expect(track).toHaveBeenCalledWith("advanced_types_toggled", {
			where: "type_list",
			shown: "yes",
		});
		expect(track).toHaveBeenCalledWith("component_type_opened", {
			component_type: "processes",
			advanced: "yes",
			via: "type_list",
		});
	});

	test("a type picked in the switcher is sent from the switcher", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await userEvent.click(screen.getByTitle("Generators"));

		// Act
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Show advanced types" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: /^Processes/ }),
		);

		// Assert
		expect(track).toHaveBeenCalledWith("advanced_types_toggled", {
			where: "type_switcher",
			shown: "yes",
		});
		expect(track).toHaveBeenCalledWith("component_type_opened", {
			component_type: "processes",
			advanced: "yes",
			via: "type_switcher",
		});
	});
});

test("hiding and showing the type list sends panel_toggled", async () => {
	// Arrange
	const track = startUserpilot();
	await open();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Hide components list" }),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Show components list" }),
	);

	// Assert
	expect(sent(track, "panel_toggled")).toEqual([
		{ panel: "type_list", open: "no" },
		{ panel: "type_list", open: "yes" },
	]);
});

test("Full view sends full_view_toggled from its button, the exit bar and Escape", async () => {
	// Arrange
	const track = startUserpilot();
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Exit full view" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	await screen.findByRole("dialog", { name: "Generators, full view" });
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(sent(track, "full_view_toggled")).toEqual([
			{ open: "yes", where: "components", via: "button" },
			{ open: "no", where: "components", via: "exit_bar" },
			{ open: "yes", where: "components", via: "button" },
			{ open: "no", where: "components", via: "escape" },
		]),
	);
});
