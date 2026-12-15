import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";
import {
	DEMO_NETWORKS,
	pressOpen,
	RAISE_GAS,
	storedWorkflow,
	typeIn,
} from "@/test/workflows";

const inputs = async () =>
	within(await screen.findByRole("group", { name: "Inputs" }));

const variables = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form
		.variables;

const loadPill = () =>
	screen.findByRole("treeitem", { name: "Load step load" });

const open = () =>
	renderWithRouter({ initialLocation: "/projects/Demo/workflows/raise-gas" });

const rename = async (from: string, to: string) => {
	await userEvent.click(
		(await inputs()).getByRole("button", { name: `Input ${from}` }),
	);
	const box = await screen.findByRole("textbox", { name: `Name of ${from}` });
	await userEvent.clear(box);
	await typeIn(box, `${to}{Enter}`);
};

const addInput = async (label: string) => {
	await pressOpen((await inputs()).getByRole("button", { name: "Add input" }));
	await userEvent.click(await screen.findByRole("menuitem", { name: label }));
};

beforeEach(() => {
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS)),
		getListNetworksMockHandler({ items: DEMO_NETWORKS }),
	);
});

test("renames an input and the steps that read it follow", async () => {
	// Arrange
	await open();

	// Act
	await rename("base", "start");

	// Assert
	expect(
		await within(await loadPill()).findByRole("button", {
			name: "Version: start",
		}),
	).toBeVisible();
	expect(variables()?.[0]?.name).toBe("start");
});

test.each(["Gas", "class", "two__bars"])(
	"refuses an input name Python cannot take: %s",
	async (name) => {
		// Arrange
		await open();

		// Act
		await rename("base", name);

		// Assert
		expect(
			screen.getByText(
				"Use lower-case letters, digits and single underscores, starting with a letter.",
			),
		).toBeVisible();
		expect(variables()).toBeUndefined();
	},
);

test("refuses a name another input has, and leaves the readers alone", async () => {
	// Arrange
	await open();

	// Act
	await rename("gas_price", "base");

	// Assert
	expect(screen.getByText("Another input is named base.")).toBeVisible();
	expect(variables()).toBeUndefined();
});

test("renames only the chosen one of two inputs of one name, and leaves the readers alone", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					...RAISE_GAS.variables,
					{ name: "base", type: "float", default: 1 },
				],
			}),
		),
	);
	await open();
	const [, second] = (await inputs()).getAllByRole("button", {
		name: "Input base",
	});
	if (second === undefined) throw new Error("No second input");

	// Act
	await userEvent.click(second);
	const box = await screen.findByRole("textbox", { name: "Name of base" });
	await userEvent.clear(box);
	await typeIn(box, "other{Enter}");

	// Assert
	expect(variables()?.map((variable) => variable.name)).toEqual([
		"base",
		"gas_price",
		"other",
	]);
	expect(
		await within(await loadPill()).findByRole("button", {
			name: "Version: base",
		}),
	).toBeVisible();
});

const twoRequired = () =>
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					{ name: "first", type: "int" },
					{ name: "second", type: "int" },
					...RAISE_GAS.variables,
				],
			}),
		),
	);

const setDefault = async (name: string, text: string) => {
	await userEvent.click(
		(await inputs()).getByRole("button", { name: `Default of ${name}` }),
	);
	const box = await screen.findByRole("textbox", {
		name: `Default of ${name}`,
	});
	await userEvent.clear(box);
	await typeIn(box, `${text}{Enter}`);
};

test("moves an input given a default after the inputs that have none", async () => {
	// Arrange
	twoRequired();
	await open();

	// Act
	await setDefault("first", "3");

	// Assert
	expect(variables()?.map((variable) => variable.name)).toEqual([
		"second",
		"first",
		"base",
		"gas_price",
	]);
});

test("moves an input whose default is cleared before the inputs that have one", async () => {
	// Arrange
	await open();

	// Act
	await setDefault("gas_price", "");

	// Assert
	expect(variables()?.map((variable) => variable.name)).toEqual([
		"gas_price",
		"base",
	]);
});

test("makes defaults set on two inputs two undo steps", async () => {
	// Arrange
	twoRequired();
	await open();

	// Act
	await setDefault("first", "3");
	await setDefault("second", "4");

	// Assert
	expect(screen.getByText("Unsaved · 2 changes")).toBeVisible();
});

test("makes defaults set on two inputs of one name two undo steps", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					...RAISE_GAS.variables,
					{ name: "dup", type: "int", default: 1 },
					{ name: "dup", type: "int", default: 2 },
				],
			}),
		),
	);
	await open();
	const setNth = async (nth: number, text: string) => {
		const buttons = (await inputs()).getAllByRole("button", {
			name: "Default of dup",
		});
		const button = buttons[nth];
		if (button === undefined) throw new Error(`No input ${nth}`);
		await userEvent.click(button);
		const box = await screen.findByRole("textbox", { name: "Default of dup" });
		await userEvent.clear(box);
		await typeIn(box, `${text}{Enter}`);
	};

	// Act
	await setNth(0, "3");
	await setNth(1, "4");

	// Assert
	expect(variables()?.filter((variable) => variable.name === "dup")).toEqual([
		{ name: "dup", type: "int", default: 3 },
		{ name: "dup", type: "int", default: 4 },
	]);
	expect(screen.getByText("Unsaved · 2 changes")).toBeVisible();
});

test("sets an input's default", async () => {
	// Arrange
	await open();
	await userEvent.click(
		(await inputs()).getByRole("button", { name: "Default of gas_price" }),
	);

	// Act
	const box = await screen.findByRole("textbox", {
		name: "Default of gas_price",
	});
	await userEvent.clear(box);
	await typeIn(box, "50{Enter}");

	// Assert
	expect(variables()?.[1]).toEqual({
		name: "gas_price",
		type: "float",
		default: 50,
	});
});

test("clears the default of a boolean and of a network input, keeping the inputs with none first", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					...RAISE_GAS.variables.slice(0, 1),
					{ name: "flag", type: "bool", default: true },
				],
			}),
		),
	);
	await open();

	// Act
	await userEvent.click(
		(await inputs()).getByRole("button", { name: "No default for flag" }),
	);

	// Assert
	expect(variables()).toEqual([
		{ name: "flag", type: "bool" },
		RAISE_GAS.variables[0],
	]);

	// Act
	await userEvent.click(
		(await inputs()).getByRole("button", { name: "No default for base" }),
	);

	// Assert
	expect(variables()).toEqual([
		{ name: "flag", type: "bool" },
		{ name: "base", type: "NetworkRef", framework: "pypsa" },
	]);
	expect(
		(await inputs()).queryByRole("button", { name: /^No default for/ }),
	).toBeNull();
});

test("picks a network input's default and takes its framework", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		(await inputs()).getByRole("button", { name: "Default of base" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ hub/ }),
	);

	// Assert
	expect(variables()?.[0]).toEqual({
		name: "base",
		type: "NetworkRef",
		framework: "calliope",
		default: { project: "Demo", name: "hub" },
	});
});

test("adds an input of each type the server lists", async () => {
	// Arrange
	await open();

	// Act
	await pressOpen((await inputs()).getByRole("button", { name: "Add input" }));

	// Assert
	const menu = within(await screen.findByRole("menu"));
	expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
		["Network", "Number", "Whole number", "True or false", "Text"],
	);

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Number" }));

	// Assert
	expect(variables()?.[0]).toEqual({ name: "value", type: "float" });
});

test("adds a network input from a project network with its framework", async () => {
	// Arrange
	await open();
	await pressOpen((await inputs()).getByRole("button", { name: "Add input" }));

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Network" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Demo / other" }),
	);

	// Assert
	expect(variables()?.at(-1)).toEqual({
		name: "network",
		type: "NetworkRef",
		framework: "pypsa",
		default: { project: "Demo", name: "other" },
	});
});

test("adds an input with no default before the inputs that have one", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [{ name: "first", type: "int" }, ...RAISE_GAS.variables],
			}),
		),
	);
	await open();

	// Act
	await addInput("Text");

	// Assert
	expect(variables()?.map((variable) => variable.name)).toEqual([
		"first",
		"value",
		"base",
		"gas_price",
	]);
});

test("removes an input, and its reads need a source", async () => {
	// Arrange
	await open();
	await userEvent.click(
		(await inputs()).getByRole("button", { name: "Input base" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Remove input" }),
	);

	// Assert
	expect(
		await within(await loadPill()).findByRole("button", {
			name: "Version: needs a source; base is gone",
		}),
	).toBeVisible();
	expect(variables()?.map((variable) => variable.name)).toEqual(["gas_price"]);
});

test("names a second new input value_2", async () => {
	// Arrange
	await open();

	// Act
	await addInput("Text");
	await addInput("Number");

	// Assert
	expect(variables()?.slice(0, 2)).toEqual([
		{ name: "value", type: "str" },
		{ name: "value_2", type: "float" },
	]);
});

test("shows an input whose default is None as none, with a ✕", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					...RAISE_GAS.variables,
					{ name: "flag", type: "bool", default: null },
				],
			}),
		),
	);
	await open();
	const chip = (await inputs()).getByRole("combobox", {
		name: "Default of flag",
	});
	expect(chip).toHaveTextContent("none");
	expect(chip).not.toHaveClass("border-dashed");

	// Act
	await userEvent.click(
		(await inputs()).getByRole("button", { name: "No default for flag" }),
	);

	// Assert
	expect(variables()).toEqual([
		{ name: "flag", type: "bool" },
		...RAISE_GAS.variables,
	]);
});

test("adds an input with no default before an input whose default is None", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [{ name: "first", type: "int", default: null }],
			}),
		),
	);
	await open();

	// Act
	await addInput("Text");

	// Assert
	expect(variables()?.map((variable) => variable.name)).toEqual([
		"value",
		"first",
	]);
});

test("clears a text input's default of None with its ✕", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				variables: [
					...RAISE_GAS.variables,
					{ name: "label", type: "str", default: null },
				],
			}),
		),
	);
	await open();

	// Act
	await userEvent.click(
		(await inputs()).getByRole("button", { name: "No default for label" }),
	);

	// Assert
	expect(variables()).toContainEqual({ name: "label", type: "str" });
});
