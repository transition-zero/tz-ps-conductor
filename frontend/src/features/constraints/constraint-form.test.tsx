import type {
	ConstraintCheckProblem,
	ConstraintCheckRequest,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import {
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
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

const WIND = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
	description: "At least 40% of demand from wind",
};
const GAS = {
	name: "gas_cap",
	expression: "sum(Generator.p_nom) <= 2000",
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

beforeEach(() => {
	checks = [];
	arrange({ supportsConstraints: true, constraints: [WIND, GAS] });
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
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
});

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function open(path = PAGE) {
	await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
}

function form() {
	return screen.getByRole("form", { name: /^(Add|Edit|Duplicate) / });
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { constraints?: unknown[] }
		| undefined;
}

async function fromRowMenu(row: string, item: string) {
	await userEvent.pointer({ keys: "[MouseRight]", target: cell(row, "name") });
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
	return screen.findByRole("form", { name: /^(Edit|Duplicate) / });
}

async function addInForm() {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add custom constraints" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	return screen.findByRole("form", { name: "Add custom constraints" });
}

function expressionBox(label = "expression") {
	return within(form()).getByRole("textbox", { name: label });
}

function typeInto(box: HTMLElement, text: string) {
	fireEvent.change(box, { target: { value: text } });
}

test("Add in a panel opens the shared form with the expression editor, and Add to draft adds the constraint", async () => {
	// Arrange
	await open();

	// Act
	const opened = await addInForm();
	const name = within(opened).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	typeInto(expressionBox(), 'sum(Generator[carrier="coal"].p) == 0');
	await userEvent.type(within(opened).getByLabelText("description"), "No coal");
	const add = within(opened).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("form")).not.toBeInTheDocument(),
	);
	expect(await stored()).toMatchObject({
		constraints: [
			{
				op: "create",
				type: "custom_constraints",
				name: "coal_out",
				body: {
					expression: 'sum(Generator[carrier="coal"].p) == 0',
					description: "No coal",
				},
			},
		],
	});
});

test("Edit… opens the shared form on the constraint, and Apply to draft records the expression change", async () => {
	// Arrange
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");
	expect(opened).toHaveAccessibleName("Edit gas_cap");

	// Act
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 2500");
	const apply = within(opened).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	expect((await stored())?.constraints).toEqual([
		{
			op: "update",
			type: "custom_constraints",
			name: "gas_cap",
			patch: { expression: "sum(Generator.p_nom) <= 2500" },
			before: { expression: "sum(Generator.p_nom) <= 2000" },
		},
	]);
});

test("a refused Apply to draft settles the form at once", async () => {
	// Arrange
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 2500");
	const apply = within(opened).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	refuseIndexedDbWrites();

	// Act
	await userEvent.click(apply);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Edit gas_cap" })).toBeNull(),
	);
});

test("Duplicate… opens the shared form with the expression copied, under a name free of every other in any case", async () => {
	// Arrange
	arrange({
		supportsConstraints: true,
		constraints: [WIND, GAS, { ...GAS, name: "GAS_CAP 2" }],
	});
	await open();

	// Act
	const opened = await fromRowMenu("gas_cap", "Duplicate…");

	// Assert
	expect(opened).toHaveAccessibleName("Duplicate gas_cap");
	expect(within(opened).getByLabelText("Name")).toHaveValue("gas_cap 3");
	expect(expressionBox()).toHaveValue(GAS.expression);
	const add = within(opened).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);
	await waitFor(async () =>
		expect((await stored())?.constraints).toMatchObject([
			{ op: "create", name: "gas_cap 3", body: { expression: GAS.expression } },
		]),
	);
});

test("an error from the check keeps Apply to draft off, and a warning does not", async () => {
	// Arrange
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");
	const apply = within(opened).getByRole("button", { name: "Apply to draft" });

	// Act
	typeInto(expressionBox(), "sum(Generator.p_nmo) <= 2000");

	// Assert
	expect(await within(opened).findByText("No attribute p_nmo.")).toBeVisible();
	expect(apply).toBeDisabled();
	typeInto(expressionBox(), 'sum(Generator[bus="Z9"].p_nom) <= 2000');
	expect(await within(opened).findByText("Matches nothing.")).toBeVisible();
	await waitFor(() => expect(apply).toBeEnabled());
});

test("Apply to draft stays off while the server cannot check an expression the browser finds nothing in", async () => {
	// Arrange
	server.use(
		getCheckNetworkConstraintsMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "about:blank",
					title: "Busy",
					status: 503,
					detail: "The network is being saved.",
				},
				{ status: 503 },
			);
		}),
	);
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");

	// Act
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 2500");

	// Assert
	expect(
		await within(opened).findByText(
			"Couldn't check: The network is being saved.",
		),
	).toBeVisible();
	expect(
		within(opened).getByRole("button", { name: "Apply to draft" }),
	).toBeDisabled();
});

test.each(["Control", "Meta"])(
	"%s+Enter in the expression applies the form",
	async (modifier) => {
		// Arrange
		await open();
		const opened = await fromRowMenu("gas_cap", "Edit…");
		typeInto(expressionBox(), "sum(Generator.p_nom) <= 2500");
		await waitFor(() =>
			expect(
				within(opened).getByRole("button", { name: "Apply to draft" }),
			).toBeEnabled(),
		);
		expressionBox().focus();

		// Act
		await userEvent.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

		// Assert
		await waitFor(async () =>
			expect((await stored())?.constraints).toMatchObject([
				{ op: "update", name: "gas_cap" },
			]),
		);
	},
);

test("Enter in the expression starts a new line and applies nothing", async () => {
	// Arrange
	await open();
	await fromRowMenu("gas_cap", "Edit…");
	const box = expressionBox() as HTMLTextAreaElement;
	box.focus();
	box.setSelectionRange(box.value.length, box.value.length);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue(`${GAS.expression}\n`);
	expect(form()).toBeVisible();
});

test("separate values give each name its own expression and its own check, and an error in one keeps Add off", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add another name" }),
	);
	await userEvent.click(
		within(opened).getByRole("button", {
			name: "Separate values for Expression",
		}),
	);
	const first = expressionBox("Expression for New custom constraint 1");
	const second = expressionBox("Expression for New custom constraint 2");

	// Act
	typeInto(first, "sum(Generator.p_nom) <= 100");
	typeInto(second, "sum(Generator.p_nmo) <= 200");

	// Assert
	await waitFor(() => {
		const sent = checks.flatMap((each) =>
			each.constraints.map((constraint) => constraint.expression),
		);
		expect(sent).toContain("sum(Generator.p_nom) <= 100");
		expect(sent).toContain("sum(Generator.p_nmo) <= 200");
	});
	expect(await within(opened).findByText("No attribute p_nmo.")).toBeVisible();
	await waitFor(() => expect(second).toHaveAttribute("aria-invalid", "true"));
	expect(first).not.toHaveAttribute("aria-invalid");
	const add = within(opened).getByRole("button", {
		name: "Add 2 custom constraints to draft",
	});
	expect(add).toBeDisabled();
	typeInto(second, "sum(Generator.p_nom) <= 200");
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);
	await waitFor(async () =>
		expect((await stored())?.constraints).toMatchObject([
			{
				op: "create",
				name: "New custom constraint 1",
				body: { expression: "sum(Generator.p_nom) <= 100" },
			},
			{
				op: "create",
				name: "New custom constraint 2",
				body: { expression: "sum(Generator.p_nom) <= 200" },
			},
		]),
	);
});

test("a name another constraint holds in another case is refused in the form", async () => {
	// Arrange
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");
	const name = within(opened).getByLabelText("Name");

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "WIND_SHARE");
	const apply = within(opened).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	expect(
		await within(opened).findByText("wind_share is already in use."),
	).toBeVisible();
	expect((await stored())?.constraints ?? []).toEqual([]);
});

test("a name holding NUL is refused in the form", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	const name = within(opened).getByLabelText("Name");

	// Act
	fireEvent.change(name, { target: { value: "coal\u0000out" } });
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add to draft" }),
	);

	// Assert
	expect(
		await within(opened).findByText("A name cannot hold the NUL character"),
	).toBeVisible();
});

test("Add with no expression says it is required and adds nothing", async () => {
	// Arrange
	await open();
	const opened = await addInForm();

	// Act
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add to draft" }),
	);

	// Assert
	expect(
		await within(opened).findByText("Expression is required."),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a constraint the draft adds with no expression is left out of the list the form's check sends", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [
			{
				op: "create",
				type: "custom_constraints",
				name: "New custom constraint 1",
				body: { expression: "" },
				id: "c1",
			},
		],
		series: {},
	});
	await open();
	await fromRowMenu("gas_cap", "Edit…");

	// Act
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 2500");

	// Assert
	await waitFor(() =>
		expect(checks.at(-1)?.constraints).toEqual([
			{
				name: WIND.name,
				expression: WIND.expression,
				description: WIND.description,
			},
			{ name: "Draft", expression: "sum(Generator.p_nom) <= 2500" },
		]),
	);
});

test("Add another name after a name the type refuses suggests one from the type's noun", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	fireEvent.change(within(opened).getByLabelText("Name"), {
		target: { value: "coal\u0000out" },
	});

	// Act
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add another name" }),
	);

	// Assert
	const names = within(opened).getAllByRole("textbox", { name: /^Name \d/ });
	expect(names.map((each) => (each as HTMLInputElement).value)).toEqual([
		"coal\u0000out",
		"New custom constraint 1",
	]);
});

test("two names alike but for case are refused as listed twice, and nothing is added", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add another name" }),
	);
	const [first, second] = within(opened).getAllByRole("textbox", {
		name: /^Name \d/,
	});
	fireEvent.change(first as HTMLElement, { target: { value: "Gas" } });
	fireEvent.change(second as HTMLElement, { target: { value: "gas" } });
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 100");
	const add = within(opened).getByRole("button", {
		name: "Add 2 custom constraints to draft",
	});
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	expect(await within(opened).findByText("gas is listed twice.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("an add of two names over another tab's write it has not heard of adds neither and says so", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add another name" }),
	);
	const [first, second] = within(opened).getAllByRole("textbox", {
		name: /^Name \d/,
	});
	fireEvent.change(first as HTMLElement, { target: { value: "cap" } });
	fireEvent.change(second as HTMLElement, { target: { value: "floor" } });
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 100");
	const add = within(opened).getByRole("button", {
		name: "Add 2 custom constraints to draft",
	});
	await waitFor(() => expect(add).toBeEnabled());
	const theirs = {
		op: "create",
		type: "custom_constraints",
		name: "CAP",
		body: { expression: "sum(Generator.p) <= 1" },
		id: "other",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		constraints: [theirs],
		series: {},
	});

	// Act
	await userEvent.click(add);

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect((await stored())?.constraints).toEqual([theirs]);
});

test("an expression the form refuses is marked invalid, described by why, and focused", async () => {
	// Arrange
	await open();
	const opened = await addInForm();

	// Act
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add to draft" }),
	);

	// Assert
	const box = expressionBox();
	await waitFor(() => expect(box).toHaveFocus());
	expect(box).toHaveAttribute("aria-invalid", "true");
	expect(box).toHaveAccessibleDescription(
		expect.stringContaining("Expression is required."),
	);
});

test("a separate expression the form refuses is marked invalid and described by why", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add another name" }),
	);
	await userEvent.click(
		within(opened).getByRole("button", {
			name: "Separate values for Expression",
		}),
	);
	typeInto(
		expressionBox("Expression for New custom constraint 1"),
		"sum(Generator.p_nom) <= 100",
	);

	const add = within(opened).getByRole("button", {
		name: "Add 2 custom constraints to draft",
	});
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	const blank = expressionBox("Expression for New custom constraint 2");
	await waitFor(() => expect(blank).toHaveAttribute("aria-invalid", "true"));
	expect(blank).toHaveAccessibleDescription(
		expect.stringContaining("Expression is required."),
	);
	expect(
		expressionBox("Expression for New custom constraint 1"),
	).not.toHaveAttribute("aria-invalid");
});

test("a description's line breaks are kept through an edit", async () => {
	// Arrange
	arrange({
		supportsConstraints: true,
		constraints: [WIND, { ...GAS, description: "First line\nSecond line" }],
	});
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");
	const description = within(opened).getByLabelText("description");
	expect(description).toHaveValue("First line\nSecond line");

	// Act
	await userEvent.type(description, " more");
	const apply = within(opened).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toMatchObject([
			{
				op: "update",
				name: "gas_cap",
				patch: { description: "First line\nSecond line more" },
			},
		]),
	);
});

test("a blank name is refused in the form, and nothing is added", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	await userEvent.clear(within(opened).getByLabelText("Name"));
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 100");
	const add = within(opened).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	expect(await within(opened).findByText("Enter a name")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("an Add stored after the filter was typed keeps the filter as typed, and focus in it", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	const name = within(opened).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 100");
	const add = within(opened).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	const release = holdIndexedDbWrites();

	// Act
	await userEvent.click(add);
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.type(filter, "wind");
	act(() => release());

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toHaveLength(1),
	);
	await act(async () => draftsSettled());
	expect(filter).toHaveValue("wind");
	expect(filter).toHaveFocus();
});

test("an Add stored after the filter was typed and focus then left it for the page keeps the filter, and moves no focus", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	const name = within(opened).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 100");
	const add = within(opened).getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	const release = holdIndexedDbWrites();

	// Act
	await userEvent.click(add);
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.type(filter, "wind");
	await userEvent.click(document.body);
	expect(document.activeElement).toBe(document.body);
	act(() => release());

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toHaveLength(1),
	);
	await act(async () => draftsSettled());
	expect(filter).toHaveValue("wind");
	expect(document.activeElement).toBe(document.body);
});

test("a row deleted while its form is open keeps the form and its input, and Apply says it is gone", async () => {
	// Arrange
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");
	await userEvent.type(within(opened).getByLabelText("description"), "Gas");
	await userEvent.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("gas_cap")),
	);

	// Act
	await userEvent.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Delete" },
		),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.constraints).toMatchObject([
			{ op: "delete", name: "gas_cap" },
		]),
	);
	const form = screen.getByRole("form", { name: "Edit gas_cap" });
	expect(within(form).getByLabelText("description")).toHaveValue("Gas");
	const apply = within(form).getByRole("button", { name: "Apply to draft" });
	await waitFor(() => expect(apply).toBeEnabled());
	await userEvent.click(apply);
	expect(
		await within(form).findByText(
			"gas_cap is no longer in the draft, so nothing was applied.",
		),
	).toBeVisible();
});

test("names pasted as lines keep what the type's own rule keeps, a leading U+FEFF among it", async () => {
	// Arrange
	await open();
	const opened = await addInForm();
	await userEvent.click(within(opened).getByLabelText("Name"));

	// Act
	await userEvent.paste("﻿gas_cap\n coal_cap ");

	// Assert
	const names = within(opened).getAllByRole("textbox", { name: /^Name \d/ });
	expect(names.map((each) => (each as HTMLInputElement).value)).toEqual([
		"﻿gas_cap",
		"coal_cap",
	]);
	typeInto(expressionBox(), "sum(Generator.p_nom) <= 100");
	const add = within(opened).getByRole("button", {
		name: "Add 2 custom constraints to draft",
	});
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);
	await waitFor(async () =>
		expect((await stored())?.constraints).toMatchObject([
			{ op: "create", name: "﻿gas_cap" },
			{ op: "create", name: "coal_cap" },
		]),
	);
});

test.each(["Control", "Meta"])(
	"after a checked expression is changed, Apply and %s+Enter write nothing until the new check answers",
	async (modifier) => {
		// Arrange
		arrange({
			supportsConstraints: true,
			constraints: [WIND, GAS],
			fields: { generators: [field("p_nom")] },
		});
		const held = "sum(Generator.p_nom) <= 2600";
		const asked: string[] = [];
		server.use(
			getCheckNetworkConstraintsMockHandler(async ({ request }) => {
				const body = (await request.json()) as ConstraintCheckRequest;
				const expressions = body.constraints.map((each) => each.expression);
				asked.push(...expressions);
				if (expressions.includes(held)) await delay("infinite");
				return {
					constraints: body.constraints.map(({ name }) => ({
						name,
						problems: [],
						quantities: [],
					})),
				};
			}),
		);
		await open();
		const opened = await fromRowMenu("gas_cap", "Edit…");
		typeInto(expressionBox(), "sum(Generator.p_nom) <= 2500");
		const apply = within(opened).getByRole("button", {
			name: "Apply to draft",
		});
		await waitFor(() => expect(apply).toBeEnabled());

		// Act
		typeInto(expressionBox(), held);
		await waitFor(() => expect(asked).toContain(held));
		expressionBox().focus();
		await userEvent.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

		// Assert
		expect(apply).toBeDisabled();
		expect(form()).toBe(opened);
		expect(await stored()).toBeUndefined();
	},
);

test("a form whose expression is drawn again, as when separate values merge, leaves focus on the name it chose", async () => {
	// Arrange
	await open();
	const opened = await fromRowMenu("gas_cap", "Duplicate…");
	await waitFor(() => expect(expressionBox()).toHaveFocus());
	await userEvent.click(
		within(opened).getByRole("button", { name: "Add another name" }),
	);
	await userEvent.click(
		within(opened).getByRole("button", {
			name: "Separate values for Expression",
		}),
	);

	// Act
	await userEvent.click(
		within(opened).getByRole("button", { name: "Remove name 2" }),
	);

	// Assert
	await waitFor(() =>
		expect(within(opened).getByLabelText("Name")).toHaveFocus(),
	);
	await act(async () => draftsSettled());
	expect(within(opened).getByLabelText("Name")).toHaveFocus();
});

test("a submit by another path than Apply writes nothing while the check refuses the expression", async () => {
	// Arrange
	await open();
	const opened = await fromRowMenu("gas_cap", "Edit…");
	typeInto(expressionBox(), "sum(Generator.p_nmo) <= 2000");
	expect(await within(opened).findByText("No attribute p_nmo.")).toBeVisible();

	// Act
	act(() => (opened as HTMLFormElement).requestSubmit());

	// Assert
	await act(async () => draftsSettled());
	expect(form()).toBe(opened);
	expect(await stored()).toBeUndefined();
});
