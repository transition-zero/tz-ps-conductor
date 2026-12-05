import type {
	Constraint,
	ConstraintCheckProblem,
	ConstraintCheckRequest,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { beforeEach, describe, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const KEY = draftKey("gb", "zonal");
const PAGE = `${NETWORK}/components/custom_constraints`;

const WIND: Constraint = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
	description: "At least 40% of demand from wind",
};
const GAS: Constraint = {
	name: "gas_cap",
	expression: "sum(Generator.p_nom) <= 2000",
	description: "",
};
const SPREAD: Constraint = {
	name: "gas_cap",
	expression: "sum(Generator.p_nom)\n<= 2000",
	description: "",
};

const ERROR: ConstraintCheckProblem = {
	severity: "error",
	message: "No attribute p_nmo.",
	position: 0,
	end: 1,
};
const WARNING: ConstraintCheckProblem = {
	severity: "warning",
	message: "Matches nothing.",
	position: 0,
	end: 1,
};

let checks: ConstraintCheckRequest[];

function arrangeWith(constraints: Constraint[]) {
	arrange({ supportsConstraints: true, constraints });
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			checks.push(body);
			return {
				constraints: body.constraints.map(({ name, expression }) => ({
					name,
					problems: expression.includes("p_nmo")
						? [ERROR]
						: expression.includes("Z9")
							? [WARNING]
							: [],
					quantities: [],
				})),
			};
		}),
		getPreviewNetworkExpressionMockHandler({
			version_id: "v7",
			timesteps: [],
			matched: 0,
			components: [],
			value: null,
			problem: null,
		}),
	);
}

beforeEach(() => {
	checks = [];
	arrangeWith([WIND, GAS]);
});

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function open() {
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { constraints?: unknown[] }
		| undefined;
}

const update = (name: string, patch: object, before: object) => ({
	op: "update",
	type: "custom_constraints",
	name,
	patch,
	before,
});

async function editInCell(row: string, text: string) {
	const user = userEvent.setup();
	act(() => cell(row, "expression").focus());
	await user.keyboard("{Enter}");
	const box = await screen.findByRole("textbox", {
		name: `Expression of ${row}`,
	});
	fireEvent.change(box, { target: { value: text } });
	await user.keyboard("{Enter}");
}

describe("a cell edit", () => {
	test("Enter on a one-line expression edits it in its cell, and the edit writes the constraint part", async () => {
		// Arrange
		await open();

		// Act
		await editInCell("gas_cap", "sum(Generator.p_nom) <= 2500");

		// Assert
		expect((await stored())?.constraints).toEqual([
			update(
				"gas_cap",
				{ expression: "sum(Generator.p_nom) <= 2500" },
				{ expression: GAS.expression },
			),
		]);
		expect(screen.queryByRole("form")).not.toBeInTheDocument();
		await waitFor(() =>
			expect(cell("gas_cap", "expression")).toHaveTextContent(
				"sum(Generator.p_nom) <= 2500",
			),
		);
	});

	test.each([
		[
			"a syntax error",
			"sum(Generator.p_nom <= 2500",
			"Expected `,` or `)`, but found the end.",
		],
		[
			"an unknown type",
			"sum(Generatr.p_nom) <= 2500",
			"PyPSA has no component type `Generatr`.",
		],
	])(
		"with %s is refused in the cell and writes nothing",
		async (_, typed, why) => {
			// Arrange
			await open();

			// Act
			await editInCell("gas_cap", typed);

			// Assert
			expect(await screen.findByRole("alert")).toHaveTextContent(why);
			expect(
				screen.getByRole("textbox", { name: "Expression of gas_cap" }),
			).toBeVisible();
			expect(await stored()).toBeUndefined();
		},
	);
});

describe("a range write", () => {
	test("a paste with an unknown name is refused and listed, and the rest is written", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("wind_share", "expression"));

		// Act
		await user.paste("sum(Generatr.p_nom) <= 1\nsum(Generator.p_nom) <= 2500");

		// Assert
		expect(await screen.findByText("Pasted into 1 cell")).toBeVisible();
		const listed = screen.getByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent("wind_share");
		expect(listed).toHaveTextContent("PyPSA has no component type `Generatr`.");
		expect((await stored())?.constraints).toEqual([
			update(
				"gas_cap",
				{ expression: "sum(Generator.p_nom) <= 2500" },
				{ expression: GAS.expression },
			),
		]);
	});

	test("a fill down from an expression with a syntax error is refused and listed", async () => {
		// Arrange
		arrangeWith([
			{ name: "a_broken", expression: "sum(Generator.p_nom <= 1" },
			GAS,
		]);
		const user = userEvent.setup();
		await renderWithRouter({ initialLocation: PAGE });
		await screen.findByTestId(gridTestId.cell("a_broken", "name"));
		await user.click(cell("a_broken", "expression"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		await user.keyboard("{Control>}d{/Control}");

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent(
			"gas_capExpected `,` or `)`, but found the end.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("a paste naming an attribute of a type whose fields are not read yet is written, and the server check then marks it", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("gas_cap", "expression"));

		// Act
		await user.paste("sum(Generator.p_nmo) <= 2500");

		// Assert
		await waitFor(async () =>
			expect((await stored())?.constraints).toEqual([
				update(
					"gas_cap",
					{ expression: "sum(Generator.p_nmo) <= 2500" },
					{ expression: GAS.expression },
				),
			]),
		);
		expect(
			await within(cell("gas_cap", "expression")).findByText(
				"Error: No attribute p_nmo.",
			),
		).toBeInTheDocument();
	});
});

describe("a multi-line expression", () => {
	beforeEach(() => arrangeWith([WIND, SPREAD]));

	test("is not edited in its cell: Enter opens the form on it", async () => {
		// Arrange
		await open();
		act(() => cell("gas_cap", "expression").focus());

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(
			await screen.findByRole("form", { name: "Edit gas_cap" }),
		).toBeVisible();
		expect(
			screen.queryByRole("textbox", { name: "Expression of gas_cap" }),
		).not.toBeInTheDocument();
	});

	test("takes no paste: it is listed and the rest is written", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("wind_share", "expression"));

		// Act
		await user.paste("sum(Generator.p_nom) <= 1\nsum(Generator.p_nom) <= 2");

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent("gas_capexpression spans several lines");
		expect((await stored())?.constraints).toEqual([
			update(
				"wind_share",
				{ expression: "sum(Generator.p_nom) <= 1" },
				{ expression: WIND.expression },
			),
		]);
	});

	test("takes no fill down", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("wind_share", "expression"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		await user.keyboard("{Control>}d{/Control}");

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent("gas_capexpression spans several lines");
		expect(await stored()).toBeUndefined();
	});
});

describe("the server check", () => {
	test("marks the cells whose expression it finds an error or a warning in", async () => {
		// Arrange
		arrangeWith([
			{ ...WIND, expression: "sum(Generator.p_nmo) >= 1" },
			{ ...GAS, expression: "sum(Generator[bus=Z9].p_nom) <= 2000" },
			{ name: "solar_cap", expression: "sum(Generator.p_nom) <= 10" },
		]);

		// Act
		await open();

		// Assert
		expect(
			await within(cell("wind_share", "expression")).findByText(
				"Error: No attribute p_nmo.",
			),
		).toBeInTheDocument();
		expect(
			within(cell("gas_cap", "expression")).getByText(
				"Warning: Matches nothing.",
			),
		).toBeInTheDocument();
		expect(
			within(cell("solar_cap", "expression")).queryByText(/^(Error|Warning):/),
		).not.toBeInTheDocument();
	});

	test("sends the list the draft leaves, with a blank expression left out", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [],
			constraints: [
				{
					op: "create",
					type: "custom_constraints",
					name: "New custom constraint 1",
					id: "n1",
					body: { expression: "" },
				},
			],
			series: {},
		});

		// Act
		await open();

		// Assert
		await waitFor(() => expect(checks).not.toHaveLength(0));
		expect(checks.at(-1)?.constraints).toEqual([WIND, GAS]);
	});

	test("on an earlier version is not asked", async () => {
		// Act
		await renderWithRouter({
			initialLocation: `${NETWORK}/versions/v3/components/custom_constraints`,
		});
		await screen.findByTestId(gridTestId.cell("wind_share", "name"));

		// Assert
		await act(async () => new Promise((done) => setTimeout(done, 50)));
		expect(checks).toEqual([]);
	});
});
