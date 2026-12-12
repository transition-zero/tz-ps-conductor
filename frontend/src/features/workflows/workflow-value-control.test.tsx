import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListWorkflowStepsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import {
	BOUNDED_STEP,
	DEMO_NETWORKS,
	EXTRA_STEPS,
	pressOpen,
	RAISE_GAS,
	storedWorkflow,
	WORKFLOW_STEPS,
} from "@/test/workflows";

const pill = (name: string) => screen.findByRole("treeitem", { name });

const serve = (form: WorkflowForm) =>
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", form)));

const withSteps = (...steps: WorkflowNode[]): WorkflowForm => ({
	...RAISE_GAS,
	steps,
});

const load: WorkflowNode = {
	kind: "step",
	id: "load",
	step: "workflow.load",
	input: { $var: "base" },
};

const solve: WorkflowNode = {
	kind: "step",
	id: "solve",
	step: "workflow.solve",
};

const capped: WorkflowNode = {
	kind: "step",
	id: "capped",
	step: "extra.capped",
};

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

const nodeOf = (id: string) =>
	draftForm()?.steps.find(
		(node) => node.kind !== "finished_when" && node.id === id,
	);

beforeEach(() => {
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, ...EXTRA_STEPS],
		}),
		getListNetworksMockHandler({ items: DEMO_NETWORKS }),
	);
	serve(RAISE_GAS);
});

test("edits a number in place", async () => {
	// Arrange
	serve(withSteps(load, capped));
	await open();
	const step = await pill("Capped step capped");

	// Act
	await userEvent.click(within(step).getByRole("button", { name: "Limit" }));
	const field = await screen.findByRole("textbox", { name: "Limit" });
	await userEvent.clear(field);
	await userEvent.type(field, "30{Enter}");

	// Assert
	expect(
		await within(step).findByRole("button", { name: "Limit" }),
	).toHaveTextContent("30");
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
	expect(nodeOf("capped")).toMatchObject({ input: 30 });
});

test("drops an edit on Escape", async () => {
	// Arrange
	serve(withSteps(load, capped));
	await open();
	const step = await pill("Capped step capped");
	await userEvent.click(within(step).getByRole("button", { name: "Limit" }));

	// Act
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Limit" }),
		"30{Escape}",
	);

	// Assert
	await expect
		.poll(() => screen.queryByRole("textbox", { name: "Limit" }))
		.toBeNull();
	expect(draftForm()).toBeUndefined();
});

test("writes nothing when Enter confirms a composition", async () => {
	// Arrange
	serve(withSteps(load, capped));
	await open();
	const step = await pill("Capped step capped");
	await userEvent.click(within(step).getByRole("button", { name: "Limit" }));
	const field = await screen.findByRole("textbox", { name: "Limit" });
	await userEvent.type(field, "30");

	// Act
	fireEvent.keyDown(field, { key: "Enter", isComposing: true });

	// Assert
	expect(field).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("refuses a number it cannot read", async () => {
	// Arrange
	serve(withSteps(load, capped));
	await open();
	const step = await pill("Capped step capped");
	await userEvent.click(within(step).getByRole("button", { name: "Limit" }));

	// Act
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Limit" }),
		"lots{Enter}",
	);

	// Assert
	expect(screen.getByText("Enter a number.")).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Limit" })).toBeInvalid();
	expect(draftForm()).toBeUndefined();
});

test("stays open with its problem when a click outside meets a number it cannot read", async () => {
	// Arrange
	serve(withSteps(load, capped));
	await open();
	const step = await pill("Capped step capped");
	await userEvent.click(within(step).getByRole("button", { name: "Limit" }));
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Limit" }),
		"lots",
	);

	// Act
	await userEvent.click(document.body);

	// Assert
	expect(screen.getByRole("textbox", { name: "Limit" })).toBeInvalid();
	expect(screen.getByText("Enter a number.")).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("picks a choice", async () => {
	// Arrange
	serve(withSteps(load, solve));
	await open();
	const step = await pill("Solve step solve");

	// Act
	await pressOpen(
		within(step).getByRole("combobox", { name: "On infeasible" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: "fail" }));

	// Assert
	expect(
		within(step).getByRole("combobox", { name: "On infeasible" }),
	).toHaveTextContent("fail");
	expect(nodeOf("solve")).toMatchObject({
		keywords: { on_infeasible: "fail" },
	});
});

test("reads a value from an input through the reference menu", async () => {
	// Arrange
	serve(withSteps(load, capped));
	await open();
	const step = await pill("Capped step capped");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Read limit from…" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /gas_price/ }),
	);

	// Assert
	const chip = await within(step).findByRole("button", {
		name: "Limit: gas_price",
	});
	expect(chip).toHaveClass("text-brand");
	expect(nodeOf("capped")).toMatchObject({ input: { $var: "gas_price" } });
});

test("offers only what fits, and the rest on Show more", async () => {
	// Arrange
	serve(withSteps(load, solve, capped));
	await open();
	const step = await pill("Capped step capped");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Read limit from…" }),
	);

	// Assert
	const menu = within(await screen.findByRole("dialog"));
	const options = () =>
		menu.getAllByRole("option").map((option) => option.textContent);
	expect(options()).toEqual(
		expect.arrayContaining([
			expect.stringContaining("gas_price"),
			expect.stringContaining("solve.objective"),
		]),
	);
	expect(options().some((text) => text?.startsWith("load"))).toBe(false);

	// Act
	await userEvent.click(menu.getByRole("option", { name: /^Show \d+ more/ }));

	// Assert
	expect(options().some((text) => text?.startsWith("load"))).toBe(true);
});

test("offers a step in a loop body neither the steps before the loop nor an item", async () => {
	// Arrange
	await open();
	const step = await pill("Change step raise");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Net: loop input" }),
	);

	// Assert
	const menu = within(await screen.findByRole("dialog"));
	expect(menu.getByRole("option", { name: /^solve\b/ })).toBeVisible();
	expect(menu.getByRole("option", { name: /The pass's input/ })).toBeVisible();
	expect(menu.queryByRole("option", { name: /^load\b/ })).toBeNull();
	expect(
		menu.queryByRole("option", { name: /The item of the pass/ }),
	).toBeNull();
});

test("finds a loop's values by the words the menu shows", async () => {
	// Arrange
	await open();
	const step = await pill("Change step raise");
	await userEvent.click(
		within(step).getByRole("button", { name: "Net: loop input" }),
	);
	const menu = within(await screen.findByRole("dialog"));

	// Act
	await userEvent.type(menu.getByPlaceholderText("Find a value"), "pass");

	// Assert
	expect(menu.getByRole("option", { name: /The pass's input/ })).toBeVisible();
	expect(menu.queryByRole("option", { name: /^solve\b/ })).toBeNull();
});

test("returns a read value to a fixed one", async () => {
	// Arrange
	serve(
		withSteps(load, {
			...capped,
			input: { $var: "gas_price" },
		}),
	);
	await open();
	const step = await pill("Capped step capped");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Limit: gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);

	// Assert
	expect(
		await within(step).findByRole("button", { name: "Limit" }),
	).toHaveTextContent("5");
	expect(nodeOf("capped")).not.toHaveProperty("input");
});

test("marks a read whose source is gone", async () => {
	// Arrange
	serve(withSteps(load, { ...capped, input: { $output: "gone" } }));

	// Act
	await open();

	// Assert
	const chip = await within(await pill("Capped step capped")).findByRole(
		"button",
		{ name: "Limit: needs a source; gone is gone" },
	);
	expect(chip).toHaveTextContent("gone· needs a source");
	expect(chip).toHaveClass("border-dashed", "text-destructive");
});

test("opens a picker again with its search cleared after a choice", async () => {
	// Arrange
	await open();
	const inputs = within(await screen.findByRole("group", { name: "Inputs" }));
	await userEvent.click(
		inputs.getByRole("button", { name: "Default of base" }),
	);
	await userEvent.type(
		within(await screen.findByRole("dialog")).getByRole("combobox"),
		"other",
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ other/ }),
	);
	await expect.poll(() => screen.queryByRole("dialog")).toBeNull();

	// Act
	await userEvent.click(
		inputs.getByRole("button", { name: "Default of base" }),
	);

	// Assert
	expect(
		within(await screen.findByRole("dialog")).getByRole("combobox"),
	).toHaveValue("");
});

test("picks a project network for a step and reads it through an input", async () => {
	// Arrange
	serve(withSteps(load, { kind: "step", id: "save", step: "workflow.save" }));
	await open();
	const step = await pill("Save step save");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "As new version of" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ other/ }),
	);

	// Assert
	expect(
		await within(step).findByRole("button", {
			name: "As new version of: network",
		}),
	).toBeVisible();
	expect(draftForm()?.variables.at(-1)).toEqual({
		name: "network",
		type: "NetworkRef",
		framework: "pypsa",
		default: { project: "Demo", name: "other" },
	});
	expect(screen.getByText("Unsaved · 1 change")).toBeVisible();
});

test("keeps the focus on Save as when its target changes", async () => {
	// Arrange
	serve(
		withSteps(load, {
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_version_of: { $var: "base" } },
		}),
	);
	await open();
	const step = await pill("Save step save");
	const target = within(step).getByRole("combobox", { name: "Save as" });
	target.focus();

	// Act
	await userEvent.keyboard("{Enter}");
	await userEvent.click(
		await screen.findByRole("option", { name: "as new network" }),
	);

	// Assert
	await waitFor(() => expect(nodeOf("save")).not.toHaveProperty("keywords"));
	await waitFor(() =>
		expect(
			within(step).getByRole("combobox", { name: "Save as" }),
		).toHaveFocus(),
	);
});

test("saves as a new network under a name typed in, and as a new version of no network at once", async () => {
	// Arrange
	serve(
		withSteps(load, {
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_version_of: { $var: "base" } },
		}),
	);
	const { queryClient } = await open();
	const step = await pill("Save step save");

	// Act
	await pressOpen(within(step).getByRole("combobox", { name: "Save as" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "as new network" }),
	);

	// Assert
	expect(nodeOf("save")).toEqual({
		kind: "step",
		id: "save",
		step: "workflow.save",
	});

	// Act
	await userEvent.click(
		await within(step).findByRole("button", { name: "As new network" }),
	);
	const name = await screen.findByPlaceholderText("Name the new network");
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getListNetworksQueryKey("Demo")),
		).toBeDefined(),
	);

	// Assert
	expect(screen.queryByRole("option", { name: /Demo \/ other/ })).toBeNull();

	// Act
	await userEvent.type(name, "fresh");
	await userEvent.click(
		await screen.findByRole("option", { name: "Use “fresh” as a new network" }),
	);

	// Assert
	expect(nodeOf("save")).toMatchObject({
		keywords: { as_new_network: { project: "Demo", name: "fresh" } },
	});
	expect(
		await within(step).findByRole("button", { name: "As new network" }),
	).toHaveTextContent("Demo / fresh");
});

test("offers no input or reference for a new network, and refuses a name the project holds", async () => {
	// Arrange
	serve(
		withSteps(load, {
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_network: { $var: "base" } },
		}),
	);
	await open();
	const step = await pill("Save step save");

	// Act
	await userEvent.click(
		await within(step).findByRole("button", { name: "As new network" }),
	);
	await userEvent.type(
		await screen.findByPlaceholderText("Name the new network"),
		"other",
	);

	// Assert
	const choices = within(await screen.findByRole("listbox"));
	expect(choices.queryByText("Inputs")).toBeNull();
	expect(choices.queryByRole("option", { name: "base" })).toBeNull();
	expect(
		within(step).queryByRole("button", { name: /Read as new network from/ }),
	).toBeNull();
	expect(
		await screen.findByRole("option", { name: "other already exists" }),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		screen.queryByRole("option", { name: "Use “other” as a new network" }),
	).toBeNull();
});

test.each([
	[
		"while the project's networks load",
		async () => {
			await delay("infinite");
			return { items: [] };
		},
		"Waiting for the networks in Demo",
	],
	[
		"when the project's networks cannot be read",
		() => {
			throw HttpResponse.json({ detail: "down" }, { status: 500 });
		},
		"Could not read the networks in Demo",
	],
])("takes no typed name for a new network %s", async (_, networks, reason) => {
	// Arrange
	server.use(getListNetworksMockHandler(networks));
	serve(
		withSteps(load, {
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_network: { $var: "base" } },
		}),
	);
	await open();
	const step = await pill("Save step save");
	await userEvent.click(
		await within(step).findByRole("button", { name: "As new network" }),
	);

	// Act
	await userEvent.type(
		await screen.findByPlaceholderText("Name the new network"),
		"fresh{Enter}",
	);

	// Assert
	expect(await screen.findByRole("option", { name: reason })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	expect(
		screen.queryByRole("option", { name: "Use “fresh” as a new network" }),
	).toBeNull();
	expect(nodeOf("save")).toBeUndefined();
});

test("refuses only the names the project holds while a failed re-read keeps its list", async () => {
	// Arrange
	serve(
		withSteps(load, {
			kind: "step",
			id: "save",
			step: "workflow.save",
			keywords: { as_new_network: { $var: "base" } },
		}),
	);
	const { queryClient } = await open();
	const step = await pill("Save step save");
	await userEvent.click(
		await within(step).findByRole("button", { name: "As new network" }),
	);
	const key = getListNetworksQueryKey("Demo");
	await waitFor(() =>
		expect(queryClient.getQueryState(key)?.status).toBe("success"),
	);
	server.use(
		getListNetworksMockHandler(() => {
			throw HttpResponse.json({ detail: "down" }, { status: 500 });
		}),
	);
	await queryClient.refetchQueries({ queryKey: key });
	expect(queryClient.getQueryState(key)).toMatchObject({
		status: "error",
		data: expect.anything(),
	});

	// Act
	await userEvent.type(
		await screen.findByPlaceholderText("Name the new network"),
		"fresh",
	);

	// Assert
	expect(
		await screen.findByRole("option", { name: "Use “fresh” as a new network" }),
	).not.toHaveAttribute("aria-disabled", "true");
	expect(
		screen.queryByRole("option", {
			name: "Could not read the networks in Demo",
		}),
	).toBeNull();
});

test("reuses the input that already names a network", async () => {
	// Arrange
	serve(withSteps(load, { kind: "step", id: "save", step: "workflow.save" }));
	await open();
	const step = await pill("Save step save");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "As new version of" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ short-of-supply/ }),
	);

	// Assert
	expect(
		await within(step).findByRole("button", {
			name: "As new version of: base",
		}),
	).toBeVisible();
	expect(draftForm()?.variables).toHaveLength(2);
});

test("adds an input for a network in a loop body rather than reuse one whose name the loop's call takes", async () => {
	// Arrange
	serve({
		...withSteps({
			kind: "for_each",
			id: "each",
			items: { $var: "start" },
			body: [{ kind: "step", id: "save", step: "workflow.save" }],
		}),
		variables: [
			{
				name: "start",
				type: "NetworkRef",
				framework: "pypsa",
				default: { project: "Demo", name: "short-of-supply" },
			},
		],
	});
	await open();
	const step = await pill("Save step save");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "As new version of" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /Demo \/ short-of-supply/ }),
	);

	// Assert
	expect(
		await within(step).findByRole("button", {
			name: "As new version of: network",
		}),
	).toBeVisible();
	expect(draftForm()?.variables.map((variable) => variable.name)).toEqual([
		"start",
		"network",
	]);
});

test("disables an input in a loop body's network picker whose name the loop's call takes", async () => {
	// Arrange
	serve({
		...withSteps({
			kind: "for_each",
			id: "each",
			items: { $var: "base" },
			body: [{ kind: "step", id: "load", step: "workflow.load" }],
		}),
		variables: [
			...RAISE_GAS.variables,
			{
				name: "start",
				type: "NetworkRef",
				framework: "pypsa",
				default: { project: "Demo", name: "short-of-supply" },
			},
		],
	});
	await open();
	const step = await pill("Load step load");

	// Act
	await userEvent.click(within(step).getByRole("button", { name: "Version" }));

	// Assert
	const option = await screen.findByRole("option", { name: /^start/ });
	expect(option).toHaveAttribute("aria-disabled", "true");
	expect(option).toHaveTextContent("Taken by each");
});

test.each([
	[
		"pins a version",
		{
			name: "base",
			type: "NetworkRef",
			framework: "pypsa",
			default: { project: "Demo", name: "other", version_id: "v-7" },
		},
		/Demo \/ other/,
	],
	[
		"is of another framework",
		{
			name: "base",
			type: "NetworkRef",
			framework: "calliope",
			default: { project: "Demo", name: "other" },
		},
		/Demo \/ other/,
	],
] as const)(
	"adds an input for a network rather than reuse one whose default %s",
	async (_, held, option) => {
		// Arrange
		serve({
			...withSteps(load, { kind: "step", id: "save", step: "workflow.save" }),
			variables: [held],
		});
		await open();
		const step = await pill("Save step save");

		// Act
		await userEvent.click(
			within(step).getByRole("button", { name: "As new version of" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: option }));

		// Assert
		expect(
			await within(step).findByRole("button", {
				name: "As new version of: network",
			}),
		).toBeVisible();
		expect(draftForm()?.variables.at(-1)).toEqual({
			name: "network",
			type: "NetworkRef",
			framework: "pypsa",
			default: { project: "Demo", name: "other" },
		});
	},
);

const serveBounded = (bound: WorkflowValue) => {
	server.use(
		getListWorkflowStepsMockHandler({
			items: [...WORKFLOW_STEPS, BOUNDED_STEP],
		}),
	);
	serve({
		...RAISE_GAS,
		variables: [
			...RAISE_GAS.variables,
			{ name: "fuel", type: "str", default: "gas" },
			{ name: "flag", type: "bool", default: true },
		],
		steps: [
			load,
			{
				kind: "step",
				id: "bounded",
				step: "extra.bounded",
				keywords: { bound },
			},
		],
	});
};

test.each([
	["add", "$add", null, 0],
	["scale", "$scale", { $var: "fuel" }, 1],
	["add", "$add", { $var: "flag" }, 0],
	["scale", "$scale", { $var: "gas_price" }, { $var: "gas_price" }],
])(
	"switching a bound change to %s (%s) from %j reads the operand as a number",
	async (word, operation, operand, expected) => {
		// Arrange
		serveBounded({ $set: operand });
		await open();
		const step = await pill("Bounded step bounded");

		// Act
		await pressOpen(
			within(step).getByRole("combobox", { name: "How bound changes" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: word }));

		// Assert
		expect(nodeOf("bounded")).toMatchObject({
			keywords: { bound: { [operation]: expected } },
		});
	},
);

test.each([
	[{ $var: "fuel" }, 0],
	[{ $var: "gas_price" }, { $var: "gas_price" }],
])(
	"switching a bound change to set from a read of %j keeps only a number",
	async (operand, expected) => {
		// Arrange
		serveBounded({ $add: operand });
		await open();
		const step = await pill("Bounded step bounded");

		// Act
		await pressOpen(
			within(step).getByRole("combobox", { name: "How bound changes" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: "set" }));

		// Assert
		expect(nodeOf("bounded")).toMatchObject({
			keywords: { bound: { $set: expected } },
		});
	},
);

test("reads a bound's amount from an input, offering no yes/no one as fitting", async () => {
	// Arrange
	serveBounded({ $add: 5 });
	await open();
	const step = await pill("Bounded step bounded");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Read amount of bound from…" }),
	);
	const menu = within(await screen.findByRole("dialog"));
	const named = menu
		.getAllByRole("option")
		.map((option) => option.querySelector("span")?.textContent);
	await userEvent.click(menu.getByRole("option", { name: /gas_price/ }));

	// Assert
	expect(named).not.toContain("flag");
	expect(nodeOf("bounded")).toMatchObject({
		keywords: { bound: { $add: { $var: "gas_price" } } },
	});
	expect(
		await within(step).findByRole("button", {
			name: "Amount of bound: gas_price",
		}),
	).toBeVisible();
});

test("a fixed value chosen for a bound's amount replaces the read only once a number is entered", async () => {
	// Arrange
	serveBounded({ $add: { $var: "gas_price" } });
	await open();
	const step = await pill("Bounded step bounded");
	await userEvent.click(
		within(step).getByRole("button", { name: "Amount of bound: gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);

	// Assert
	expect(draftForm()).toBeUndefined();

	// Act
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Amount of bound" }),
		"30{Enter}",
	);

	// Assert
	expect(nodeOf("bounded")).toMatchObject({
		keywords: { bound: { $add: 30 } },
	});
});

test("a fixed value chosen for a bound's amount and left empty keeps the read", async () => {
	// Arrange
	serveBounded({ $scale: { $var: "gas_price" } });
	await open();
	const step = await pill("Bounded step bounded");
	await userEvent.click(
		within(step).getByRole("button", { name: "Amount of bound: gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		await within(step).findByRole("button", {
			name: "Amount of bound: gas_price",
		}),
	).toBeVisible();
	expect(draftForm()).toBeUndefined();
});

test("shows a bound's amount that reads a removed input as needing a source", async () => {
	// Arrange
	serveBounded({ $scale: { $var: "gone" } });

	// Act
	await open();

	// Assert
	expect(
		await within(await pill("Bounded step bounded")).findByRole("button", {
			name: "Amount of bound: needs a source; gone is gone",
		}),
	).toBeVisible();
});

// The server reads a bound only as a finite number, whatever the change.
test.each(["$add", "$set"])(
	"clearing a bound's %s amount writes nothing and asks for a number",
	async (operation) => {
		// Arrange
		serveBounded({ [operation]: 5 });
		await open();
		const step = await pill("Bounded step bounded");
		await userEvent.click(
			within(step).getByRole("button", { name: "Amount of bound" }),
		);
		const box = await screen.findByRole("textbox", { name: "Amount of bound" });

		// Act
		await userEvent.clear(box);
		await userEvent.type(box, "{Enter}");

		// Assert
		expect(screen.getByText("Enter a number.")).toBeVisible();
		expect(draftForm()).toBeUndefined();
	},
);

test("edits nothing on a step the catalog lacks", async () => {
	// Arrange
	serve(
		withSteps(load, {
			kind: "step",
			id: "mystery",
			step: "extra.mystery",
			keywords: { depth: 3 },
		}),
	);

	// Act
	await open();

	// Assert
	const step = await pill("extra.mystery step mystery");
	expect(
		within(step)
			.queryAllByRole("button")
			.map((button) => button.getAttribute("aria-label") ?? button.textContent),
	).toEqual(["Run to here", "Run from here", "More for mystery"]);
	expect(within(step).queryByRole("combobox")).toBeNull();
});

test("editing a chip keeps the selection", async () => {
	// Arrange
	const { router } = await open("?step=load");
	const step = await pill("Solve step solve");

	// Act
	await pressOpen(
		within(step).getByRole("combobox", { name: "On infeasible" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: "fail" }));

	// Assert
	expect(router.state.location.search).toMatchObject({ step: "load" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Default of gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Input base" }),
	);

	// Assert
	expect(router.state.location.search).toMatchObject({ step: "load" });
});

test("keeps Use a fixed value and Show more whatever the search", async () => {
	// Arrange
	serve(withSteps(load, { ...capped, input: { $var: "gas_price" } }));
	await open();
	const step = await pill("Capped step capped");
	await userEvent.click(
		within(step).getByRole("button", { name: "Limit: gas_price" }),
	);
	const menu = within(await screen.findByRole("dialog"));

	// Act
	await userEvent.type(menu.getByRole("combobox", { name: /Search/ }), "zzz");

	// Assert
	expect(menu.getByRole("option", { name: "Use a fixed value" })).toBeVisible();
	expect(menu.getByRole("option", { name: /^Show \d+ more/ })).toBeVisible();
});

test("finds a value by its name, not by the name of its group", async () => {
	// Arrange
	serve(withSteps(load, capped));
	await open();
	const step = await pill("Capped step capped");
	await userEvent.click(
		within(step).getByRole("button", { name: "Read limit from…" }),
	);
	const menu = within(await screen.findByRole("dialog"));

	// Act
	await userEvent.type(
		menu.getByRole("combobox", { name: /Search/ }),
		"inputs",
	);

	// Assert
	expect(menu.queryByRole("option", { name: /gas_price/ })).toBeNull();
});

test("counts one value that does not fit in the singular", async () => {
	// Arrange
	serve(withSteps(capped));
	await open();
	const step = await pill("Capped step capped");

	// Act
	await userEvent.click(
		within(step).getByRole("button", { name: "Read limit from…" }),
	);

	// Assert
	expect(
		await screen.findByRole("option", {
			name: "Show 1 more that does not fit",
		}),
	).toBeVisible();
});

test("keeps a variadic first parameter's read under its name once it is cleared", async () => {
	// Arrange
	serve(
		withSteps({
			kind: "step",
			id: "sum",
			step: "extra.combine",
			keywords: { values: [1, 2] },
		}),
	);
	await open();
	const step = await pill("Combine step sum");
	await userEvent.click(
		within(step).getByRole("button", { name: "Read values from…" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /gas_price/ }),
	);
	await userEvent.click(
		await within(step).findByRole("button", { name: "Values: gas_price" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "Use a fixed value" }),
	);

	// Act
	await userEvent.click(
		await within(step).findByRole("button", { name: "Read values from…" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /gas_price/ }),
	);

	// Assert
	expect(nodeOf("sum")).toEqual({
		kind: "step",
		id: "sum",
		step: "extra.combine",
		keywords: { values: { $var: "gas_price" } },
	});
});
