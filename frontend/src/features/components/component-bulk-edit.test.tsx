import { describe, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import { storeDraft, storedDraft } from "#/test/draft";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	fieldReference,
	network,
	networkPage,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", {
			display_name: "Bus",
			value_type: "string",
			required: true,
			references: fieldReference("Bus"),
		}),
		field("p_nom", { display_name: "P Nom", default: 0 }),
		field("n_mod", { display_name: "N Mod", value_type: "int", default: 1 }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			default: 1,
			series_support: "optional",
		}),
	],
});

const GENERATORS = [
	component("Generator", "solar", { bus: "ES1", p_nom: 10 }),
	component("Generator", "ccgt", { bus: "ES1", p_nom: 20, n_mod: 2 }),
	component("Generator", "wind", { bus: "ES1", p_nom: { "0": 1, "9": 2 } }),
	component("Generator", "hydro", { bus: "ES1", p_nom: 40 }),
];

function arrange() {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-8",
		component_counts: { generators: GENERATORS.length },
	});
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(componentPage(GENERATORS)),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-8",
			series: { generators: { p_max_pu: { solar: 24 } } },
		}),
	);
	localStorage.setItem(
		"composer.columns.PyPSA/generators",
		JSON.stringify(["bus", "p_nom", "n_mod", "p_max_pu"]),
	);
	storeDraft([
		{
			op: "delete",
			type: "generators",
			name: "hydro",
			cascade: false,
			referrers: [],
		},
	]);
}

async function renderGenerators() {
	arrange();
	await renderComponentGrid();
	await screen.findByTestId(gridTestId.cell("hydro", "p_max_pu"));
	return userEvent.setup();
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

function patches() {
	return Object.fromEntries(
		(storedDraft()?.entries ?? []).map(
			(entry: {
				name: string;
				op: string;
				patch?: Record<string, unknown>;
			}) => [entry.name, entry.patch ?? entry.op],
		),
	);
}

async function notWritten() {
	const list = await screen.findByRole("list", { name: "Not written" });
	return within(list)
		.getAllByRole("listitem")
		.map((item) =>
			[...item.children].map((part) => part.textContent).join(" "),
		);
}

async function openMenu(
	user: ReturnType<typeof userEvent.setup>,
	target: HTMLElement,
) {
	await user.pointer({ keys: "[MouseRight]", target });
	return within(await screen.findByRole("menu"));
}

// solar to hydro, P Nom to P Max Pu, with the focus left on solar's P Nom.
async function selectFromSolar(user: ReturnType<typeof userEvent.setup>) {
	await user.click(cell("solar", "p_nom"));
	await user.keyboard(
		"{Shift>}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}{ArrowRight}{/Shift}",
	);
}

const SET_EVERYWHERE = {
	solar: { p_nom: 2.5 },
	ccgt: { p_nom: 2.5, p_max_pu: 2.5 },
	wind: { p_max_pu: 2.5 },
	hydro: "delete",
};

const SKIPPED_EVERYWHERE = [
	"solar N Mod: Enter a whole number.",
	"solar P Max Pu is a series",
	"ccgt N Mod: Enter a whole number.",
	"wind P Nom is a curve",
	"wind N Mod: Enter a whole number.",
	"hydro Deleted",
];

describe("setting the range to one value", () => {
	test.each(["Control", "Meta"])(
		"%s+Enter in a cell's editor sets every selected cell, and lists the ones it cannot write",
		async (modifier) => {
			// Arrange
			const user = await renderGenerators();
			await selectFromSolar(user);
			await user.keyboard("{Enter}");
			const input = await screen.findByRole("textbox", { name: "P Nom" });
			await user.clear(input);
			await user.type(input, "2.5");

			// Act
			await user.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

			// Assert
			await waitFor(() => expect(patches()).toEqual(SET_EVERYWHERE));
			expect(await notWritten()).toEqual(SKIPPED_EVERYWHERE);
			expect(
				screen.queryByRole("textbox", { name: "P Nom" }),
			).not.toBeInTheDocument();
		},
	);

	test("a value its own cell refuses stays in the editor, and nothing is set", async () => {
		// Arrange
		const user = await renderGenerators();
		await selectFromSolar(user);
		await user.keyboard("{Enter}");
		const input = await screen.findByRole("textbox", { name: "P Nom" });
		await user.clear(input);
		await user.type(input, "lots");

		// Act
		await user.keyboard("{Control>}{Enter}{/Control}");

		// Assert
		expect(await screen.findByText("Enter a number.")).toBeInTheDocument();
		expect(input).toBeInTheDocument();
		expect(patches()).toEqual({ hydro: "delete" });
	});

	test("with no range, Control+Enter sets only the cell edited", async () => {
		// Arrange
		const user = await renderGenerators();
		await selectFromSolar(user);
		await user.keyboard("{ArrowDown}{Enter}");
		const input = await screen.findByRole("textbox", { name: "P Nom" });
		await user.clear(input);
		await user.type(input, "2.5");

		// Act
		await user.keyboard("{Control>}{Enter}{/Control}");

		// Assert
		await waitFor(() =>
			expect(patches()).toEqual({ ccgt: { p_nom: 2.5 }, hydro: "delete" }),
		);
	});

	test("Set selected cells… in the right-click menu sets every selected cell, and lists the ones it cannot write", async () => {
		// Arrange
		const user = await renderGenerators();
		await selectFromSolar(user);

		// Act
		const menu = await openMenu(user, cell("ccgt", "n_mod"));
		await user.click(
			menu.getByRole("menuitem", { name: "Set selected cells…" }),
		);
		const box = within(
			await screen.findByRole("dialog", { name: "Set selected cells" }),
		);
		await user.type(box.getByRole("textbox", { name: "Value" }), "2.5");
		await user.click(box.getByRole("button", { name: "Set" }));

		// Assert
		await waitFor(() => expect(patches()).toEqual(SET_EVERYWHERE));
		expect(await notWritten()).toEqual(SKIPPED_EVERYWHERE);
		expect(
			screen.queryByRole("dialog", { name: "Set selected cells" }),
		).not.toBeInTheDocument();
	});

	test("the toolbar holds no Set selected cells or Delete", async () => {
		// Arrange
		await renderGenerators();

		// Assert
		expect(
			screen.queryByRole("button", { name: /Set selected cells/ }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Delete" }),
		).not.toBeInTheDocument();
	});
});

describe("clearing the range", () => {
	test.each(["Delete", "Backspace"])(
		"%s resets each selected cell to its default, and lists the required ones",
		async (key) => {
			// Arrange
			const user = await renderGenerators();
			await user.click(cell("ccgt", "bus"));
			await user.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}");

			// Act
			await user.keyboard(`{${key}}`);

			// Assert
			await waitFor(() =>
				expect(patches()).toEqual({
					ccgt: { p_nom: null, n_mod: null },
					hydro: "delete",
				}),
			);
			expect(await notWritten()).toEqual(["ccgt Bus is required"]);
		},
	);
});

describe("pasting into the range", () => {
	test("a paste starts at the range's top-left, and a smaller block repeats across it", async () => {
		// Arrange
		const user = await renderGenerators();
		await user.click(cell("solar", "p_nom"));
		await user.keyboard("{Shift>}");
		await user.click(cell("ccgt", "p_max_pu"));
		await user.keyboard("{/Shift}");

		// Act
		await user.paste("7\t8");

		// Assert
		await waitFor(() =>
			expect(patches()).toEqual({
				solar: { p_nom: 7, n_mod: 8 },
				ccgt: { p_nom: 7, n_mod: 8, p_max_pu: 7 },
				hydro: "delete",
			}),
		);
		expect(await notWritten()).toEqual(["solar P Max Pu is a series"]);
	});

	test("a paste larger than the range runs on past it, and the cells past the grid's edge are counted", async () => {
		// Arrange
		const user = await renderGenerators();
		await user.click(cell("ccgt", "n_mod"));

		// Act
		await user.paste('3\t0.5\t"x"\n4\t0.25\n');

		// Assert
		await waitFor(() =>
			expect(patches()).toMatchObject({
				ccgt: { n_mod: 3, p_max_pu: 0.5 },
				wind: { n_mod: 4, p_max_pu: 0.25 },
			}),
		);
		expect(
			await screen.findByText("1 pasted cell past the grid's edge left out."),
		).toBeInTheDocument();
	});
});
