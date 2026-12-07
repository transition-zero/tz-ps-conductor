import type { QueryClient } from "@tanstack/react-query";
import type {
	Constraint,
	ConstraintCheckProblem,
	ConstraintCheckRequest,
	PortFamily,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getCheckNetworkConstraintsMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkConstraintVocabularyQueryKey,
	getGetFrameworkMeasuresQueryKey,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { componentTypeQueryOptions } from "@/features/components/utils";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, CALLIOPE, field, NETWORK } from "@/test/components";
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

// Link's members past its declared fields, as PyPSA describes them.
const family = (name: string, base: string, input: boolean): PortFamily => ({
	name,
	members: `${name}2, ${name}3, …`,
	pattern: `^${name}(?:[2-9]|[1-9]\\d+)(?![\\s\\S])`,
	base,
	input,
	references: null,
});
const LINKS = {
	fields: [
		field("bus0", { value_type: "string" }),
		field("bus1", { value_type: "string" }),
		field("p_nom"),
		{ ...field("p1", { pairedInput: null }), kind: "variable" as const },
	],
	families: [family("bus", "bus1", true), family("p", "p1", false)],
};
const FIELDS = {
	generators: [
		field("carrier", { value_type: "string" }),
		field("p_nom"),
		field("p", { pairedInput: null }),
	],
	links: LINKS.fields,
};

let checks: ConstraintCheckRequest[];
// A check asked while it is set waits for it; one asked while `failing` is set fails.
let gate: Promise<void> | undefined;
let failing: boolean;

function arrangeWith(
	constraints: Constraint[],
	options: Parameters<typeof arrange>[0] = {},
) {
	arrange({
		supportsConstraints: true,
		constraints,
		fields: FIELDS,
		families: { links: LINKS.families },
		...options,
	});
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			checks.push(body);
			if (gate !== undefined) await gate;
			if (failing)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Down", status: 503 },
					{ status: 503 },
				);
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
	gate = undefined;
	failing = false;
	arrangeWith([WIND, GAS]);
});

// Holds every check asked from now on until the answer it returns is called.
function holdChecks() {
	let release = () => {};
	gate = new Promise((done) => {
		release = done;
	});
	return () => {
		gate = undefined;
		release();
	};
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function open() {
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
	return queryClient;
}

// What the form or another page would have read before the edit.
async function readFields(
	queryClient: QueryClient,
	token = "generators",
	framework = "pypsa",
) {
	await act(async () => {
		await queryClient.fetchQuery(componentTypeQueryOptions(framework, token));
	});
}

async function vocabularyRead(queryClient: QueryClient, framework = "pypsa") {
	await waitFor(() =>
		expect(
			queryClient.getQueryData(
				getGetFrameworkConstraintVocabularyQueryKey(framework),
			),
		).toBeDefined(),
	);
}

function holdVocabulary() {
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler(async () => {
			await delay("infinite");
			return { quantities: [], filter_keys: [], measure_keys: [] };
		}),
	);
}

async function measuresRead(queryClient: QueryClient) {
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getGetFrameworkMeasuresQueryKey("pypsa")),
		).toBeDefined(),
	);
}

function marksOf(row: string) {
	return within(cell(row, "expression"))
		.queryAllByText(/^(Error|Warning): /)
		.map((each) => each.textContent);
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
		[
			"a NUL in a quoted filter value",
			'sum(Generator[carrier="w\u0000ind"].p_nom) <= 2500',
			"An expression cannot hold the NUL character",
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

describe("a cell edit, with the facts it names read", () => {
	test("an unknown filter key of a type whose fields are read is refused", async () => {
		// Arrange
		const queryClient = await open();
		await readFields(queryClient);

		// Act
		await editInCell("gas_cap", 'sum(Generator[carier="wind"].p_nom) <= 5');

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Generator cannot be filtered by `carier`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("a known filter key of a type whose fields are read is written", async () => {
		// Arrange
		const queryClient = await open();
		await readFields(queryClient);

		// Act
		await editInCell("gas_cap", 'sum(Generator[carrier="wind"].p_nom) <= 5');

		// Assert
		expect((await stored())?.constraints).toHaveLength(1);
	});

	test("an output as a filter key of a type whose fields are read is refused", async () => {
		// Arrange
		const queryClient = await open();
		await readFields(queryClient);

		// Act
		await editInCell("gas_cap", "sum(Generator[p=5].p_nom) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Generator cannot be filtered by `p`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test.each([['sum(Link[bus2="zone_1"].p_nom) <= 5'], ["sum(Link.p2) <= 5"]])(
		"a port-family member, as in %s, is written",
		async (typed) => {
			// Arrange
			const queryClient = await open();
			await readFields(queryClient, "links");

			// Act
			await editInCell("gas_cap", typed);

			// Assert
			expect(await stored()).toMatchObject({
				constraints: [{ patch: { expression: typed } }],
			});
		},
	);

	test("bus, which only a filter key reads as bus0, is refused as an attribute", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient);
		await readFields(queryClient, "links");

		// Act
		await editInCell("gas_cap", "sum(Link.bus) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"`Link.bus` is not a quantity a constraint can use.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("an unknown PyPSA filter key is refused from the fields read while the vocabulary is still read", async () => {
		// Arrange
		holdVocabulary();
		const queryClient = await open();
		await readFields(queryClient);

		// Act
		await editInCell("gas_cap", 'sum(Generator[carier="wind"].p_nom) <= 5');

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Generator cannot be filtered by `carier`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("an unknown PyPSA attribute is refused from the fields read while the vocabulary is still read", async () => {
		// Arrange
		holdVocabulary();
		const queryClient = await open();
		await readFields(queryClient);

		// Act
		await editInCell("gas_cap", "sum(Generator.p_nmo) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"`Generator.p_nmo` is not a quantity a constraint can use.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("like, a keyword, is refused as a call", async () => {
		// Arrange
		const queryClient = await open();
		await measuresRead(queryClient);

		// Act
		await editInCell("gas_cap", "like(1) <= 1");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"`like` is not a function or a measure of a pypsa network.",
		);
		expect(await stored()).toBeUndefined();
	});

	test.each([
		['sum(Generator[carrier in ("wind", "solar")].p_nom) <= 5'],
		['sum(Generator[carrier not in ("wind")].p_nom) <= 5'],
		['sum(Generator[carrier like "w%"].p_nom) <= 5'],
		[
			"sum(where(Generator.p_nom > 1 and (Generator.p_nom < 5), Generator.p_nom)) <= 5",
		],
	])(
		"%s, holding a keyword before a bracket that calls nothing, is written",
		async (typed) => {
			// Arrange
			const queryClient = await open();
			await measuresRead(queryClient);
			await readFields(queryClient);

			// Act
			await editInCell("gas_cap", typed);

			// Assert
			expect(await stored()).toMatchObject({
				constraints: [{ patch: { expression: typed } }],
			});
		},
	);

	test("a keyword read as a filter key before in (…) calls nothing, whatever the fields read", async () => {
		// Arrange
		const queryClient = await open();
		await measuresRead(queryClient);

		// Act
		await editInCell("gas_cap", 'sum(Generator[like in ("wind")].p_nom) <= 5');

		// Assert
		expect(await stored()).toMatchObject({
			constraints: [
				{
					patch: { expression: 'sum(Generator[like in ("wind")].p_nom) <= 5' },
				},
			],
		});
	});

	test("objective, a result, is refused", async () => {
		// Arrange
		await open();

		// Act
		await editInCell("gas_cap", "objective() <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"`objective` is a result, which a constraint can't use.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("a function the language does not have, nor the framework as a measure, is refused", async () => {
		// Arrange
		const queryClient = await open();
		await measuresRead(queryClient);

		// Act
		await editInCell("gas_cap", "sumn(1) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"`sumn` is not a function or a measure of a pypsa network.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("a double-click on a one-line expression opens its cell editor", async () => {
		// Arrange
		await open();

		// Act
		await userEvent.dblClick(cell("gas_cap", "expression"));

		// Assert
		expect(
			await screen.findByRole("textbox", { name: "Expression of gas_cap" }),
		).toHaveValue(GAS.expression);
		expect(screen.queryByRole("form")).not.toBeInTheDocument();
	});
});

describe("a Calliope cell edit", () => {
	beforeEach(() => {
		arrangeWith([WIND, GAS], {
			framework: "calliope",
			types: CALLIOPE,
			fields: { tech_nodes: [field("flow_cap_max")] },
		});
		const keys = ["name", "nodes", "techs", "carriers"];
		server.use(
			getGetFrameworkConstraintVocabularyMockHandler({
				quantities: [
					{ name: "TechNode.flow_cap", kind: "variable", filter_keys: keys },
					{ name: "TechNode.storage_cap", kind: "variable", filter_keys: keys },
					{ name: "Tech.flow_cap", kind: "variable", filter_keys: keys },
				],
				filter_keys: ["name", "nodes", "techs", "carriers"],
				measure_keys: [],
			}),
		);
	});

	test("refuses a filter key the vocabulary does not give the quantity", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");

		// Act
		await editInCell("gas_cap", "sum(TechNode[carier=wind].flow_cap) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"`flow_cap` cannot be filtered by `carier`. Use `name`, `nodes`, `techs` or `carriers`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("refuses a filter key on a holder the vocabulary does not list the quantity under, by the quantity's own keys", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");

		// Act
		await editInCell("gas_cap", "sum(Tech[carier=wind].storage_cap) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"`storage_cap` cannot be filtered by `carier`. Use `name`, `nodes`, `techs` or `carriers`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("refuses a component's input that is no quantity, once the vocabulary is read", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");
		await readFields(queryClient, "tech_nodes", "calliope");

		// Act
		await editInCell("gas_cap", "sum(TechNode.flow_cap_max) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Calliope has no quantity `flow_cap_max`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("refuses a step through a reference", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");

		// Act
		await editInCell("gas_cap", "sum(TechNode.typo.flow_cap) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"A Calliope constraint can't follow a reference.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("refuses a type Calliope does not have as one that holds no quantity", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");

		// Act
		await editInCell("gas_cap", "sum(TechNod.flow_cap) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Calliope has no quantity on `TechNod`. Use `TechNode` or `Tech`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("refuses a selection on a type that holds no quantity", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");

		// Act
		await editInCell("gas_cap", 'sum(Node["zone"]) <= 5');

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Calliope has no quantity on `Node`. Use `TechNode` or `Tech`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("refuses a quantity on a type that holds none", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");

		// Act
		await editInCell("gas_cap", "sum(Node.flow_cap) <= 5");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Calliope has no quantity on `Node`. Use `TechNode` or `Tech`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("writes a filter key the vocabulary gives the quantity", async () => {
		// Arrange
		const queryClient = await open();
		await vocabularyRead(queryClient, "calliope");

		// Act
		await editInCell("gas_cap", "sum(TechNode[carriers=wind].flow_cap) <= 5");

		// Assert
		expect((await stored())?.constraints).toHaveLength(1);
	});

	test("writes any filter key while the vocabulary is still read", async () => {
		// Arrange
		holdVocabulary();
		await open();

		// Act
		await editInCell("gas_cap", "sum(TechNode[carier=wind].flow_cap) <= 5");

		// Assert
		expect((await stored())?.constraints).toHaveLength(1);
	});
});

describe("a range write", () => {
	test("Ctrl+Enter in an expression editor over a range refuses an unknown name in every cell and lists them", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("wind_share", "expression"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
		await user.keyboard("{Enter}");
		const box = await screen.findByRole("textbox", {
			name: "Expression of gas_cap",
		});

		// Act
		fireEvent.change(box, { target: { value: "sum(Generatr.p_nom) <= 1" } });
		await user.keyboard("{Control>}{Enter}{/Control}");

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent(
			"wind_sharePyPSA has no component type `Generatr`.",
		);
		expect(listed).toHaveTextContent(
			"gas_capPyPSA has no component type `Generatr`.",
		);
		expect(await stored()).toBeUndefined();
	});

	test("a Set over Expression through Description, from the Description editor, writes the descriptions and lists each expression it refuses", async () => {
		// Arrange
		const user = userEvent.setup();
		const typed = "sum(Generator.p_nom <= 1";
		await open();
		await user.click(cell("wind_share", "expression"));
		await user.keyboard("{Shift>}");
		await user.click(cell("gas_cap", "description"));
		await user.keyboard("{/Shift}");
		await user.keyboard("{Enter}");
		const box = await screen.findByRole("textbox", {
			name: "Description of gas_cap",
		});

		// Act
		fireEvent.change(box, { target: { value: typed } });
		await user.keyboard("{Control>}{Enter}{/Control}");

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		const why = "Expected `,` or `)`, but found the end.";
		expect(listed).toHaveTextContent(`wind_share${why}`);
		expect(listed).toHaveTextContent(`gas_cap${why}`);
		expect((await stored())?.constraints).toEqual([
			update(
				"wind_share",
				{ description: typed },
				{ description: WIND.description },
			),
			update("gas_cap", { description: typed }, { description: "" }),
		]);
	});

	test("a paste holding NUL is refused and listed", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("gas_cap", "expression"));

		// Act
		await user.paste('sum(Generator[carrier="w\u0000ind"].p_nom) <= 1');

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent(
			"gas_capAn expression cannot hold the NUL character",
		);
		expect(await stored()).toBeUndefined();
	});

	test("a paste of an expression over several lines into a one-line cell is refused and listed", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("gas_cap", "expression"));

		// Act
		await user.paste('"sum(Generator.p_nom)\n<= 1"');

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent("gas_capexpression spans several lines");
		expect(await stored()).toBeUndefined();
	});

	test("a fill down from an expression over several lines into a one-line cell is refused and listed", async () => {
		// Arrange
		arrangeWith([{ ...SPREAD, name: "a_spread" }, GAS]);
		const user = userEvent.setup();
		await renderWithRouter({ initialLocation: PAGE });
		await screen.findByTestId(gridTestId.cell("a_spread", "name"));
		await user.click(cell("a_spread", "expression"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		await user.keyboard("{Control>}d{/Control}");

		// Assert
		const listed = await screen.findByRole("list", { name: "Not written" });
		expect(listed).toHaveTextContent("gas_capexpression spans several lines");
		expect(await stored()).toBeUndefined();
	});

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

describe("the form", () => {
	test.each([['sum(Link[bus2="zone_1"].p_nom)'], ["sum(Link.p2)"]])(
		"finds nothing unknown in a port-family member, as in %s, beside an unknown it does find",
		async (member) => {
			// Arrange
			const user = userEvent.setup();
			await open();
			holdChecks();
			await user.click(
				screen.getByRole("button", {
					name: "More ways to add custom constraints",
				}),
			);
			await user.click(
				await screen.findByRole("menuitem", { name: "Add in a panel…" }),
			);
			const form = await screen.findByRole("form", {
				name: "Add custom constraints",
			});

			// Act
			fireEvent.change(
				within(form).getByRole("textbox", { name: "expression" }),
				{ target: { value: `${member} <= sum(Link.p_nmo)` } },
			);

			// Assert
			expect(
				await within(form).findByText(
					/^`Link\.p_nmo` is not a quantity a constraint can use/,
				),
			).toBeVisible();
			expect(
				within(form).queryByText(/cannot be filtered|`Link\.p2`/),
			).not.toBeInTheDocument();
		},
	);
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

	test("is refused when pasted into Set selected cells over expressions", async () => {
		// Arrange
		const user = userEvent.setup();
		arrangeWith([WIND, GAS]);
		await open();
		await user.click(cell("wind_share", "expression"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
		await user.pointer({
			keys: "[MouseRight]",
			target: cell("gas_cap", "expression"),
		});
		await user.click(
			await screen.findByRole("menuitem", { name: "Set selected cells…" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: "Set selected cells" }),
		);
		const box = dialog.getByRole("textbox", { name: "Expression" });
		await user.click(box);

		// Act
		await user.paste('sum(Generator[carrier="wind\nfarm"].p_nom) <= 5');

		// Assert
		expect(await dialog.findByRole("alert")).toHaveTextContent(
			"expression spans several lines",
		);
		expect(box).toHaveValue("");
		expect(await stored()).toBeUndefined();
	});

	test("is refused when pasted into an open cell editor, which keeps its text", async () => {
		// Arrange
		const user = userEvent.setup();
		arrangeWith([WIND, GAS]);
		await open();
		act(() => cell("gas_cap", "expression").focus());
		await user.keyboard("{Enter}");
		const box = await screen.findByRole("textbox", {
			name: "Expression of gas_cap",
		});

		// Act
		await user.paste('sum(Generator[carrier="wind\nfarm"].p_nom) <= 5');

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"expression spans several lines",
		);
		expect(box).toHaveValue(GAS.expression);
		await user.keyboard("{Enter}");
		expect(await stored()).toBeUndefined();
	});

	test("a one-line paste ending in a line break is taken by an open cell editor", async () => {
		// Arrange
		const user = userEvent.setup();
		arrangeWith([WIND, GAS]);
		await open();
		act(() => cell("gas_cap", "expression").focus());
		await user.keyboard("{Enter}");
		const box = await screen.findByRole("textbox", {
			name: "Expression of gas_cap",
		});
		await user.clear(box);

		// Act
		await user.paste("sum(Generator.p_nom) <= 1\r\n");
		await user.keyboard("{Enter}");

		// Assert
		expect((await stored())?.constraints).toEqual([
			update(
				"gas_cap",
				{ expression: "sum(Generator.p_nom) <= 1" },
				{ expression: GAS.expression },
			),
		]);
	});

	test("a one-line paste ending in a line break is taken by Set selected cells", async () => {
		// Arrange
		const user = userEvent.setup();
		arrangeWith([WIND, GAS]);
		await open();
		await user.click(cell("gas_cap", "expression"));
		await user.pointer({
			keys: "[MouseRight]",
			target: cell("gas_cap", "expression"),
		});
		await user.click(
			await screen.findByRole("menuitem", { name: "Set selected cells…" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: "Set selected cells" }),
		);
		const box = dialog.getByRole("textbox", { name: "Expression" });
		await user.click(box);

		// Act
		await user.paste("sum(Generator.p_nom) <= 1\r\n");

		// Assert
		expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
		expect(box).toHaveValue("sum(Generator.p_nom) <= 1");
	});

	test("saved from the form in another tab takes no write planned against its one line", async () => {
		// Arrange
		const user = userEvent.setup();
		arrangeWith([WIND, GAS]);
		await open();
		await user.click(cell("gas_cap", "expression"));
		const fromForm = update(
			"gas_cap",
			{ expression: SPREAD.expression },
			{ expression: GAS.expression },
		);
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [],
			constraints: [fromForm],
			series: {},
		});

		// Act
		await user.paste("sum(Generator.p_nom) <= 1");

		// Assert
		expect(await screen.findByText("1 cell not written")).toBeVisible();
		expect(screen.getByRole("list", { name: "Not written" })).toHaveTextContent(
			"gas_capexpression spans several lines",
		);
		expect((await stored())?.constraints).toEqual([fromForm]);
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

describe("a multi-line description", () => {
	const NOTED: Constraint = {
		...GAS,
		name: "noted",
		description: "Caps wind\nper zone",
	};
	beforeEach(() => arrangeWith([WIND, NOTED]));

	test("is not edited in its cell: Enter opens the form on it", async () => {
		// Arrange
		await open();
		act(() => cell("noted", "description").focus());

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(
			await screen.findByRole("form", { name: "Edit noted" }),
		).toBeVisible();
		expect(
			screen.queryByRole("textbox", { name: "Description of noted" }),
		).not.toBeInTheDocument();
	});

	test("Enter on it opens the form with the description focused, not the expression", async () => {
		// Arrange
		await open();
		act(() => cell("noted", "description").focus());

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		const opened = await screen.findByRole("form", { name: "Edit noted" });
		await waitFor(() =>
			expect(within(opened).getByLabelText("description")).toHaveFocus(),
		);
	});

	test("Enter on it moves focus into the description of the form already open on its row", async () => {
		// Arrange
		await open();
		act(() => cell("noted", "description").focus());
		await userEvent.keyboard("{Enter}");
		const opened = await screen.findByRole("form", { name: "Edit noted" });
		await waitFor(() =>
			expect(within(opened).getByLabelText("description")).toHaveFocus(),
		);
		await userEvent.click(cell("wind_share", "name"));
		act(() => cell("noted", "description").focus());

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		await waitFor(() =>
			expect(within(opened).getByLabelText("description")).toHaveFocus(),
		);
	});

	test("a one-line description still edits in its cell", async () => {
		// Arrange
		await open();
		act(() => cell("wind_share", "description").focus());

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(
			await screen.findByRole("textbox", { name: "Description of wind_share" }),
		).toBeVisible();
	});

	test("is refused when a paste with a line break goes into an open cell editor, which keeps its text", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		act(() => cell("wind_share", "description").focus());
		await user.keyboard("{Enter}");
		const box = await screen.findByRole("textbox", {
			name: "Description of wind_share",
		});

		// Act
		await user.paste("Caps wind\nper zone");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"description spans several lines",
		);
		expect(box).toHaveValue(WIND.description);
		await user.keyboard("{Enter}");
		expect(await stored()).toBeUndefined();
	});

	test("is refused when a paste with a line break goes into Set selected cells over descriptions", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("wind_share", "description"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
		await user.pointer({
			keys: "[MouseRight]",
			target: cell("noted", "description"),
		});
		await user.click(
			await screen.findByRole("menuitem", { name: "Set selected cells…" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: "Set selected cells" }),
		);
		const box = dialog.getByRole("textbox", { name: "Description" });
		await user.click(box);

		// Act
		await user.paste("Line one\nLine two");

		// Assert
		expect(await dialog.findByRole("alert")).toHaveTextContent(
			"description spans several lines",
		);
		expect(box).toHaveValue("");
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
				{
					op: "create",
					type: "custom_constraints",
					name: "coal_out",
					id: "c1",
					body: { expression: "sum(Generator.p) == 0" },
				},
				update(
					"gas_cap",
					{ expression: "sum(Generator.p_nom) <= 2500" },
					{ expression: GAS.expression },
				),
			],
			series: {},
		});

		// Act
		await open();

		// Assert
		await waitFor(() => expect(checks).not.toHaveLength(0));
		const sent = checks.at(-1)?.constraints ?? [];
		expect(sent).toHaveLength(3);
		expect(sent).toEqual(
			expect.arrayContaining([
				WIND,
				{ ...GAS, expression: "sum(Generator.p_nom) <= 2500" },
				{ name: "coal_out", expression: "sum(Generator.p) == 0" },
			]),
		);
	});

	test("leaves out a row whose text the API would refuse, and still marks the rest", async () => {
		// Arrange
		arrangeWith([{ ...WIND, expression: "sum(Generator.p_nmo) >= 1" }, GAS]);
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [],
			constraints: [
				update(
					"gas_cap",
					{ description: "held\u0000over" },
					{ description: "" },
				),
			],
			series: {},
		});

		// Act
		await open();

		// Assert
		expect(
			await within(cell("wind_share", "expression")).findByText(
				"Error: No attribute p_nmo.",
			),
		).toBeInTheDocument();
		expect(checks.at(-1)?.constraints.map(({ name }) => name)).toEqual([
			"wind_share",
		]);
	});

	test("marks only the row it was sent, not a stale draft's add of the same name and expression", async () => {
		// Arrange
		const wrong = { ...WIND, expression: "sum(Generator.p_nmo) >= 1" };
		arrangeWith([wrong, GAS]);
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v6",
			entries: [],
			constraints: [
				{
					op: "create",
					type: "custom_constraints",
					name: wrong.name,
					id: "c9",
					body: { expression: wrong.expression },
				},
			],
			series: {},
		});

		// Act
		await open();

		// Assert
		await within(cell("wind_share", "expression")).findByText(
			"Error: No attribute p_nmo.",
		);
		expect(marksOf("c9")).toEqual([]);
	});

	describe("as the list changes", () => {
		beforeEach(() =>
			arrangeWith([
				{ ...WIND, expression: "sum(Generator.p_nmo) >= 1" },
				{ ...GAS, expression: "sum(Generator[bus=Z9].p_nom) <= 2000" },
			]),
		);

		async function openMarked() {
			const queryClient = await open();
			await within(cell("wind_share", "expression")).findByText(
				"Error: No attribute p_nmo.",
			);
			return queryClient;
		}

		test("an expression fixed in its cell loses its mark before the next answer, and the other rows keep theirs", async () => {
			// Arrange
			await openMarked();
			const release = holdChecks();
			const asked = checks.length;

			// Act
			await editInCell("wind_share", "sum(Generator.p_nom) >= 1");

			// Assert
			await waitFor(() => expect(checks.length).toBeGreaterThan(asked));
			expect(marksOf("wind_share")).toEqual([]);
			expect(marksOf("gas_cap")).toEqual(["Warning: Matches nothing."]);
			release();
		});

		test.each([["wind_min"], ["Wind_share"]])(
			"a row renamed to %s loses its mark until the check answers for its new name",
			async (to) => {
				// Arrange
				const user = userEvent.setup();
				await openMarked();
				const release = holdChecks();
				const asked = checks.length;

				// Act
				await user.dblClick(cell("wind_share", "name"));
				const name = await screen.findByRole("textbox", { name: "Name" });
				await user.clear(name);
				await user.type(name, `${to}{Enter}`);

				// Assert
				await waitFor(() => expect(checks.length).toBeGreaterThan(asked));
				expect(marksOf("wind_share")).toEqual([]);
				expect(marksOf("gas_cap")).toEqual(["Warning: Matches nothing."]);
				release();
				await waitFor(() =>
					expect(marksOf("wind_share")).toEqual(["Error: No attribute p_nmo."]),
				);
			},
		);

		test("a new current version saved elsewhere drops the marks until its check answers", async () => {
			// Arrange
			const queryClient = await openMarked();
			arrangeWith(
				[
					{ ...WIND, expression: "sum(Generator.p_nmo) >= 1" },
					{ ...GAS, expression: "sum(Generator[bus=Z9].p_nom) <= 2000" },
				],
				{ currentVersion: "v8" },
			);
			const release = holdChecks();

			// Act
			await act(async () => {
				await queryClient.invalidateQueries({
					queryKey: getGetNetworkQueryKey("gb", "zonal"),
				});
			});

			// Assert
			await waitFor(() => expect(marksOf("wind_share")).toEqual([]));
			expect(marksOf("gas_cap")).toEqual([]);
			release();
			await waitFor(() =>
				expect(marksOf("wind_share")).toEqual(["Error: No attribute p_nmo."]),
			);
			expect(marksOf("gas_cap")).toEqual(["Warning: Matches nothing."]);
		});

		test("an answer dropped for a newer version does not come back when a stale draft returns to its version", async () => {
			// Arrange
			const queryClient = await openMarked();
			arrangeWith(
				[
					{ ...WIND, expression: "sum(Generator.p_nmo) >= 1" },
					{ ...GAS, expression: "sum(Generator[bus=Z9].p_nom) <= 2000" },
				],
				{ currentVersion: "v8" },
			);
			const release = holdChecks();
			await act(async () => {
				await queryClient.invalidateQueries({
					queryKey: getGetNetworkQueryKey("gb", "zonal"),
				});
			});
			await waitFor(() => expect(marksOf("wind_share")).toEqual([]));
			const asked = checks.length;

			// Act
			storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
				baseVersion: "v7",
				entries: [
					{
						op: "update",
						type: "generators",
						name: "Z1 gas",
						patch: { p_nom: 1800 },
						before: { p_nom: 1600 },
					},
				],
				series: {},
			});
			new BroadcastChannel("conductor.drafts").postMessage(KEY);

			// Assert
			await waitFor(() => expect(checks.length).toBeGreaterThan(asked));
			expect(checks.at(-1)?.draft?.version_id).toBe("v7");
			expect(marksOf("wind_share")).toEqual([]);
			expect(marksOf("gas_cap")).toEqual([]);
			release();
		});

		test("a check that fails drops the marks", async () => {
			// Arrange
			await openMarked();
			failing = true;
			const asked = checks.length;

			// Act
			await editInCell("gas_cap", "sum(Generator.p_nom) <= 1");

			// Assert
			await waitFor(() => expect(checks.length).toBeGreaterThan(asked));
			await waitFor(() => expect(marksOf("wind_share")).toEqual([]));
		});
	});

	test("on an earlier version is never asked", async () => {
		// Arrange
		arrangeWith([WIND, GAS], {
			status: "not_run",
			versions: [
				{
					version_id: "v2",
					version_number: 2,
					title: "Edit 2",
					created_at: "2026-11-01T09:30:00Z",
					parent_version_id: null,
					status: "succeeded",
				},
				{
					version_id: "v3",
					version_number: 3,
					title: "Edit 3",
					created_at: "2026-11-01T09:30:00Z",
					parent_version_id: null,
					status: "not_run",
				},
			],
		});

		// Act
		await renderWithRouter({
			initialLocation: `${NETWORK}/versions/v3/components/custom_constraints`,
		});

		// Assert
		expect(await screen.findByRole("link", { name: "Open v2" })).toBeVisible();
		expect(checks).toEqual([]);
	});
});
