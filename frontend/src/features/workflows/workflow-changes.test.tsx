import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { field } from "@/test/components";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";
import {
	GENERATOR_HANDLERS,
	pressOpen,
	RAISE_GAS,
	storedWorkflow,
} from "@/test/workflows";

const pill = (name: string) => screen.findByRole("treeitem", { name });

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));

const load: WorkflowNode = {
	kind: "step",
	id: "load",
	step: "workflow.load",
	input: { $var: "base" },
};

const calculate: WorkflowNode = {
	kind: "step",
	id: "calculate",
	step: "workflow.calculate",
};

const change = (keywords: Record<string, unknown>): WorkflowNode => ({
	kind: "step",
	id: "raise",
	step: "workflow.change",
	keywords: { component_type: "Generator", name: "gas", ...keywords },
});

const open = () =>
	renderWithRouter({ initialLocation: "/projects/Demo/workflows/raise-gas" });

const keywordsOf = (id: string) => {
	const node = useWorkflowDrafts
		.getState()
		.drafts.Demo?.["raise-gas"]?.stored?.form.steps.find(
			(each) => each.kind === "step" && each.id === id,
		);
	return node?.kind === "step" ? node.keywords : undefined;
};

const typeInto = async (label: string, text: string) => {
	const box = await screen.findByRole("textbox", { name: label });
	await userEvent.clear(box);
	await userEvent.type(box, text);
};

beforeEach(() => {
	server.use(...GENERATOR_HANDLERS);
	serve({ ...RAISE_GAS, steps: [load, change({ p_nom: { $add: 20 } })] });
});

test("edits an expression with completions from the Load step's network", async () => {
	// Arrange
	serve({ ...RAISE_GAS, steps: [load, calculate] });
	await open();
	const step = await pill("Calculate step calculate");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Expression" }),
	);
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Expression" }),
		"Gen",
	);

	// Assert
	expect(
		await screen.findByRole("option", { name: /Generator/ }),
	).toBeVisible();
	expect(keywordsOf("calculate")).toEqual({ expression: "Gen" });
});

test("edits an expression with no completions when no Load step names a network", async () => {
	// Arrange
	let typeReads = 0;
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			typeReads += 1;
			return { items: [] };
		}),
	);
	serve({ ...RAISE_GAS, steps: [calculate] });
	await open();
	const step = await pill("Calculate step calculate");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Expression" }),
	);
	await typeInto("Expression", "Gen");

	// Assert
	expect(screen.getByRole("textbox", { name: "Expression" })).toHaveClass(
		"font-mono",
	);
	expect(keywordsOf("calculate")).toEqual({ expression: "Gen" });
	expect(typeReads).toBe(0);
});

test("changes how an attribute changes", async () => {
	// Arrange
	await open();
	const step = await pill("Change step raise");

	// Act
	await pressOpen(
		within(step).getByRole("combobox", { name: "How p_nom changes" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: "scale" }));

	// Assert
	await expect
		.poll(() =>
			within(step).getByRole("combobox", { name: "How p_nom changes" }),
		)
		.toHaveTextContent("scale");
	expect(step).toHaveTextContent(/scale.*p_nom\s*by\s*20/);
	expect(keywordsOf("raise")).toMatchObject({ p_nom: { $scale: 20 } });
});

test.each([
	["add", "$add", 0],
	["scale", "$scale", 1],
])(
	"switching a set text to %s writes a number the editor can change",
	async (word, operation, number) => {
		// Arrange
		serve({ ...RAISE_GAS, steps: [load, change({ carrier: { $set: "on" } })] });
		await open();
		const step = await pill("Change step raise");

		// Act
		await pressOpen(
			within(step).getByRole("combobox", { name: "How carrier changes" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: word }));

		// Assert
		expect(keywordsOf("raise")).toMatchObject({
			carrier: { [operation]: number },
		});
		await userEvent.click(
			await within(step).findByRole("button", { name: "Amount of carrier" }),
		);
		await typeInto("Amount of carrier", "5{Enter}");
		expect(keywordsOf("raise")).toMatchObject({ carrier: { [operation]: 5 } });
	},
);

test.each([
	["add", "$add", null, 0],
	["scale", "$scale", null, 1],
	["add", "$add", { $var: "fuel" }, 0],
	["scale", "$scale", { $var: "fuel" }, 1],
	["add", "$add", { $var: "flag" }, 0],
	["add", "$add", { $var: "gas_price" }, { $var: "gas_price" }],
	["add", "$add", 7, 7],
])(
	"switching a set to %s (%s) from %j reads the operand as a number",
	async (word, operation, operand, expected) => {
		// Arrange
		serve({
			...RAISE_GAS,
			variables: [
				...RAISE_GAS.variables,
				{ name: "fuel", type: "str", default: "gas" },
				{ name: "flag", type: "bool", default: true },
			],
			steps: [load, change({ p_nom: { $set: operand } })],
		});
		await open();
		const step = await pill("Change step raise");

		// Act
		await pressOpen(
			within(step).getByRole("combobox", { name: "How p_nom changes" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: word }));

		// Assert
		expect(keywordsOf("raise")).toMatchObject({
			p_nom: { [operation]: expected },
		});
	},
);

test("offers the component type's input attributes", async () => {
	// Arrange
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", {
			name: "Attribute of the change of p_nom",
		}),
	);

	// Assert
	const menu = within(await screen.findByRole("dialog"));
	expect(
		await menu.findByRole("option", { name: "marginal_cost" }),
	).toBeVisible();
	expect(menu.getByRole("option", { name: "p_nom" })).toBeVisible();
	expect(menu.queryByRole("option", { name: "p" })).toBeNull();

	// Act
	await userEvent.click(menu.getByRole("option", { name: "marginal_cost" }));

	// Assert
	expect(keywordsOf("raise")).toEqual({
		component_type: "Generator",
		name: "gas",
		marginal_cost: { $add: 20 },
	});
});

test("adds a change, and removes one", async () => {
	// Arrange
	await open();
	const step = await pill("Change step raise");
	await within(step).findByRole("button", {
		name: "Attribute of the change of p_nom",
	});

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Change another value" }),
	);

	// Assert
	expect(keywordsOf("raise")).toMatchObject({
		p_nom: { $add: 20 },
		marginal_cost: { $set: null },
	});

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Remove the change of p_nom" }),
	);

	// Assert
	expect(keywordsOf("raise")).toEqual({
		component_type: "Generator",
		name: "gas",
		marginal_cost: { $set: null },
	});
});

test("takes text for a set and only a number for add and scale", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		steps: [load, change({ carrier: { $set: null }, p_nom: { $add: 20 } })],
	});
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Amount of carrier" }),
	);
	await typeInto("Amount of carrier", "on{Enter}");

	// Assert
	expect(keywordsOf("raise")).toMatchObject({ carrier: { $set: "on" } });

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Amount of carrier" }),
	);
	await typeInto("Amount of carrier", "true{Enter}");

	// Assert
	expect(keywordsOf("raise")).toMatchObject({ carrier: { $set: true } });

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Amount of p_nom" }),
	);
	await typeInto("Amount of p_nom", "x{Enter}");

	// Assert
	expect(screen.getByText("Enter a number.")).toBeVisible();
	expect(keywordsOf("raise")).toMatchObject({ p_nom: { $add: 20 } });
});

const serveRead = () =>
	serve({
		...RAISE_GAS,
		steps: [load, change({ p_nom: { $add: { $var: "gas_price" } } })],
	});

const chooseFixed = async () => {
	const step = await pill("Change step raise");
	await userEvent.click(
		within(step).getByRole("button", { name: "Amount of p_nom: gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);
	return step;
};

test("a fixed value chosen for an amount that reads an input replaces the read only once a number is entered", async () => {
	// Arrange
	serveRead();
	await open();
	const step = await chooseFixed();

	// Assert
	expect(keywordsOf("raise")).toBeUndefined();

	// Act
	await typeInto("Amount of p_nom", "30{Enter}");

	// Assert
	expect(keywordsOf("raise")).toMatchObject({ p_nom: { $add: 30 } });
	expect(
		await within(step).findByRole("button", { name: "Amount of p_nom" }),
	).toHaveTextContent("30");
});

test("a fixed value chosen for an amount and left empty keeps the read", async () => {
	// Arrange
	serveRead();
	await open();
	const step = await chooseFixed();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		await within(step).findByRole("button", {
			name: "Amount of p_nom: gas_price",
		}),
	).toBeVisible();
	expect(keywordsOf("raise")).toBeUndefined();
});

test.each(["$set", "$add"])(
	"a %s offers as fitting a scalar input, never a network",
	async (operation) => {
		// Arrange
		serve({
			...RAISE_GAS,
			steps: [load, change({ p_nom: { [operation]: 1 } })],
		});
		await open();
		const step = await pill("Change step raise");

		// Act
		await userEvent.click(
			within(step).getByRole("button", { name: "Read amount of p_nom from…" }),
		);

		// Assert
		const menu = within(await screen.findByRole("dialog"));
		const named = menu
			.getAllByRole("option")
			.map((option) => option.querySelector("span")?.textContent);
		expect(named).toContain("gas_price");
		expect(named).not.toContain("base");
		expect(named).not.toContain("load");
	},
);

test.each([
	["$set", true],
	["$add", false],
])("a %s offers a yes/no input as fitting: %s", async (operation, offered) => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [
			...RAISE_GAS.variables,
			{ name: "flag", type: "bool", default: true },
		],
		steps: [load, change({ p_nom: { [operation]: 1 } })],
	});
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Read amount of p_nom from…" }),
	);

	// Assert
	const named = within(await screen.findByRole("dialog"))
		.getAllByRole("option")
		.map((option) => option.querySelector("span")?.textContent);
	expect(named.includes("flag")).toBe(offered);
});

test("an add's amount lists a yes/no input and a number that may be none under Show more but cannot pick them", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [
			...RAISE_GAS.variables,
			{ name: "flag", type: "bool", default: true },
		],
		steps: [
			load,
			{ kind: "step", id: "solve", step: "workflow.solve" },
			change({ p_nom: { $add: 1 } }),
		],
	});
	await open();
	const step = await pill("Change step raise");
	await userEvent.click(
		within(step).getByRole("button", { name: "Read amount of p_nom from…" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: /Show \d+ more/ }),
	);
	await userEvent.click(await screen.findByRole("option", { name: /flag/ }));

	// Assert
	expect(
		await screen.findByRole("option", { name: /solve\.objective/ }),
	).toHaveTextContent("a number or none");
	expect(await screen.findByRole("option", { name: /flag/ })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	expect(keywordsOf("raise")).toBeUndefined();
});

test.each([
	["$add", undefined, true],
	["$set", { $set: null }, false],
])(
	"clearing a %s amount writes %j",
	async (operation, written, asksForNumber) => {
		// Arrange
		serve({
			...RAISE_GAS,
			steps: [load, change({ p_nom: { [operation]: 20 } })],
		});
		await open();
		const step = await pill("Change step raise");
		await userEvent.click(
			within(step).getByRole("button", { name: "Amount of p_nom" }),
		);

		// Act
		await typeInto("Amount of p_nom", "{Enter}");

		// Assert
		expect(keywordsOf("raise")?.p_nom).toEqual(written);
		expect(screen.queryByText("Enter a number.") !== null).toBe(asksForNumber);
	},
);

test("types the attribute by hand when the framework is unknown", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [{ name: "gas_price", type: "float", default: 45 }],
		steps: [change({ p_nom: { $add: 20 } })],
	});
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", {
			name: "Attribute of the change of p_nom",
		}),
	);
	await userEvent.type(
		await screen.findByRole("combobox", { name: /Search/ }),
		"efficiency",
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use efficiency" }),
	);

	// Assert
	expect(keywordsOf("raise")).toMatchObject({ efficiency: { $add: 20 } });
});

test.each([
	["id", "id is reserved for the step's id."],
	["class", "class is a Python keyword."],
	["None", "None is a Python keyword."],
	["True", "True is a Python keyword."],
	["__debug__", "Python cannot assign __debug__."],
	["\uFB01", "Python reads \uFB01 as fi."],
	[
		"a-b",
		"Use letters, digits and underscores, starting with a letter or underscore.",
	],
	[
		"\u037A",
		"Use letters, digits and underscores, starting with a letter or underscore.",
	],
])("refuses %s as an attribute typed on the canvas", async (typed, message) => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [{ name: "gas_price", type: "float", default: 45 }],
		steps: [change({ p_nom: { $add: 20 } })],
	});
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", {
			name: "Attribute of the change of p_nom",
		}),
	);
	await userEvent.type(
		await screen.findByRole("combobox", { name: /Search/ }),
		typed,
	);

	// Assert
	expect(await screen.findByRole("option", { name: message })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	expect(keywordsOf("raise")).toBeUndefined();
});

test("neither offers nor picks an attribute Python cannot take as a keyword", async () => {
	// Arrange
	server.use(
		getGetFrameworkComponentTypeMockHandler({
			component_type: "Generator",
			url_token: "generators",
			display: {
				glyph: "generic",
				rank: 1,
				visibility: "always",
				section: { slug: "supply_and_demand", rank: 30 },
				parent: null,
			},
			fields: [field("None"), field("p_nom"), field("marginal_cost")],
			port_families: [],
			referenced_by: [],
		}),
	);
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", {
			name: "Attribute of the change of p_nom",
		}),
	);

	// Assert
	const menu = within(await screen.findByRole("dialog"));
	expect(
		await menu.findByRole("option", { name: "marginal_cost" }),
	).toBeVisible();
	expect(menu.queryByRole("option", { name: "None" })).toBeNull();

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		within(step).getByRole("button", { name: "Change another value" }),
	);

	// Assert
	expect(keywordsOf("raise")).toEqual({
		component_type: "Generator",
		name: "gas",
		p_nom: { $add: 20 },
		marginal_cost: { $set: null },
	});
});

test("keeps a change from taking the name of one of the step's own parameters", async () => {
	// Arrange
	serve({
		...RAISE_GAS,
		variables: [{ name: "gas_price", type: "float", default: 45 }],
		steps: [change({ p_nom: { $add: 20 } })],
	});
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", {
			name: "Attribute of the change of p_nom",
		}),
	);
	await userEvent.type(
		await screen.findByRole("combobox", { name: /Search/ }),
		"name",
	);

	// Assert
	const refused = await screen.findByRole("option", {
		name: "The step already sets name.",
	});
	expect(refused).toHaveAttribute("aria-disabled", "true");
	await userEvent.click(refused);
	expect(keywordsOf("raise")).toBeUndefined();
	expect(within(step).getByText("gas")).toBeVisible();
});
