import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import {
	componentTypeSummary,
	componentTypeSummaryPage,
} from "#/test/fixtures";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { StepValueField } from "./step-value-field";

// The field is controlled, so the test holds the value as the side panel will.
function HeldField({
	type,
	first,
	onChange,
	references,
	refusal,
	framework,
}: {
	type: WorkflowStepValueType;
	first: unknown;
	onChange: (value: unknown) => void;
	references?: readonly string[];
	refusal?: string;
	framework?: string;
}) {
	const [value, setValue] = useState(first);
	return (
		<StepValueField
			name="held"
			label="Held"
			type={type}
			value={value}
			references={references}
			refusal={refusal}
			framework={framework}
			onChange={(next) => {
				setValue(next);
				onChange(next);
			}}
		/>
	);
}

function renderField(
	type: WorkflowStepValueType,
	value: unknown = null,
	onChange = vi.fn(),
) {
	renderWithQuery(<HeldField type={type} first={value} onChange={onChange} />);
	return onChange;
}

test("a string parameter takes text", async () => {
	// Arrange
	const onChange = renderField({ kind: "string", is_optional: false }, "");

	// Act
	await userEvent.type(screen.getByRole("textbox", { name: "Held" }), "gas");

	// Assert
	expect(onChange).toHaveBeenLastCalledWith("gas");
});

test("a number parameter takes a number, and clearing it holds none", async () => {
	// Arrange
	const onChange = renderField({ kind: "number", is_optional: true }, 20);
	const box = screen.getByRole("spinbutton", { name: "Held" });

	// Act
	await userEvent.clear(box);

	// Assert
	expect(onChange).toHaveBeenLastCalledWith(null);
});

test("a boolean parameter takes a check box", async () => {
	// Arrange
	const onChange = renderField({ kind: "boolean", is_optional: false }, false);

	// Act
	await userEvent.click(screen.getByRole("checkbox", { name: "Held" }));

	// Assert
	expect(onChange).toHaveBeenLastCalledWith(true);
});

test("an enum parameter offers each of its values", async () => {
	// Arrange
	const onChange = renderField(
		{
			kind: "enum",
			is_optional: false,
			allowed_values: ["fail", "continue"],
		},
		"fail",
	);

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Held" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "continue" }),
	);

	// Assert
	expect(onChange).toHaveBeenLastCalledWith("continue");
});

test("an expression parameter shows its syntax error", async () => {
	// Arrange
	renderField({ kind: "expression", is_optional: false }, "sum(");

	// Act
	const box = screen.getByRole("textbox", { name: "Held" });

	// Assert
	expect(box).toBeInvalid();
	expect(box).toHaveAccessibleDescription(/but found the end/);
});

test("an expression with no syntax error is not refused", () => {
	// Arrange and act
	renderField(
		{ kind: "expression", is_optional: false },
		'sum(Generator[carrier="wind"].p_nom)',
	);

	// Assert
	expect(screen.getByRole("textbox", { name: "Held" })).not.toBeInvalid();
});

test("a model parameter shows one control for each of its fields", async () => {
	// Arrange
	const onChange = renderField(
		{
			kind: "model",
			is_optional: false,
			fields: [
				{
					name: "component_type",
					type: { kind: "string", is_optional: false },
				},
				{ name: "name", type: { kind: "string", is_optional: false } },
			],
		},
		{ component_type: "Generator", name: "" },
	);

	// Act
	await userEvent.type(screen.getByRole("textbox", { name: "name" }), "gas");

	// Assert
	expect(onChange).toHaveBeenLastCalledWith({
		component_type: "Generator",
		name: "gas",
	});
});

test("a bound change takes an operation and a number", async () => {
	// Arrange
	const onChange = renderField(
		{ kind: "bound_change", is_optional: false },
		{ $set: 100 },
	);

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Held, change" }));
	await userEvent.click(await screen.findByRole("option", { name: "Add" }));

	// Assert
	expect(onChange).toHaveBeenLastCalledWith({ $add: 100 });
});

test("attribute changes take a row for each attribute, and a row can be added", async () => {
	// Arrange
	const onChange = renderField(
		{ kind: "attribute_changes", is_optional: false },
		{ p_nom: { $add: 20 } },
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Add an attribute" }),
	);

	// Assert
	expect(onChange).toHaveBeenLastCalledWith({
		p_nom: { $add: 20 },
		"": { $set: null },
	});
});

test("an attribute change row names the attribute it changes", () => {
	// Arrange and act
	renderField(
		{ kind: "attribute_changes", is_optional: false },
		{
			p_nom: { $add: 20 },
		},
	);

	// Assert
	const row = screen.getByRole("group", { name: "p_nom" });
	expect(within(row).getByRole("combobox", { name: /change/ })).toBeVisible();
});

test("a mapping parameter takes JSON", async () => {
	// Arrange
	const onChange = renderField({ kind: "mapping", is_optional: true }, null);

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Held" }),
		'{{"threads": 4}',
	);

	// Assert
	expect(onChange).toHaveBeenLastCalledWith({ threads: 4 });
});

test("a mapping parameter that is not JSON is refused", async () => {
	// Arrange
	renderField({ kind: "mapping", is_optional: true }, null);

	// Act
	await userEvent.type(screen.getByRole("textbox", { name: "Held" }), "{{");

	// Assert
	expect(screen.getByRole("textbox", { name: "Held" })).toBeInvalid();
});

test("a parameter the editor cannot build says so and takes nothing", () => {
	// Arrange and act
	renderField({ kind: "unknown", is_optional: false });

	// Assert
	expect(screen.getByText(/cannot build a control/)).toBeVisible();
	expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

test("a network parameter says that a step reads its network from the step before it", () => {
	// Arrange and act
	renderField({ kind: "network", is_optional: false });

	// Assert
	expect(screen.getByText(/reads its network/)).toBeVisible();
});

test("an attribute row keeps the focus while its name is typed", async () => {
	// Arrange
	renderField({ kind: "attribute_changes", is_optional: false }, {});
	await userEvent.click(
		screen.getByRole("button", { name: "Add an attribute" }),
	);
	const name = screen.getByRole("textbox", { name: "Attribute" });

	// Act
	await userEvent.type(name, "p_nom");

	// Assert
	expect(name).toHaveValue("p_nom");
	expect(name).toHaveFocus();
});

test("two attribute rows of one name are refused, and neither change is lost", async () => {
	// Arrange
	const onChange = renderField(
		{ kind: "attribute_changes", is_optional: false },
		{ p_nom: { $add: 20 }, p_max: { $set: 5 } },
	);
	onChange.mockClear();
	const rows = screen.getAllByRole("textbox", { name: "Attribute" });

	// Act
	await userEvent.clear(rows[1] as HTMLElement);
	await userEvent.type(rows[1] as HTMLElement, "p_nom");

	// Assert
	expect(rows[1]).toBeInvalid();
	expect(screen.getAllByRole("textbox", { name: "Attribute" })).toHaveLength(2);
	expect(onChange).not.toHaveBeenLastCalledWith({ p_nom: { $add: 20 } });
});

test("a Set of an attribute takes text as well as a number", async () => {
	// Arrange
	const onChange = renderField(
		{ kind: "attribute_changes", is_optional: false },
		{ carrier: { $set: "" } },
	);

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "carrier, value" }),
		"gas",
	);

	// Assert
	expect(onChange).toHaveBeenLastCalledWith({ carrier: { $set: "gas" } });
});

test("a JSON field stops refusing when its value is replaced", async () => {
	// Arrange
	const { rerender } = renderWithQuery(
		<StepValueField
			name="held"
			label="Held"
			type={{ kind: "mapping", is_optional: true }}
			value={null}
			onChange={() => undefined}
		/>,
	);
	await userEvent.type(screen.getByRole("textbox", { name: "Held" }), "{{");
	expect(screen.getByRole("textbox", { name: "Held" })).toBeInvalid();

	// Act
	rerender(
		<StepValueField
			name="held"
			label="Held"
			type={{ kind: "mapping", is_optional: true }}
			value={{ threads: 4 }}
			onChange={() => undefined}
		/>,
	);

	// Assert
	expect(screen.getByRole("textbox", { name: "Held" })).not.toBeInvalid();
});

function RestorableField({
	type,
	first,
}: {
	type: WorkflowStepValueType;
	first: unknown;
}) {
	const [value, setValue] = useState(first);
	return (
		<>
			<StepValueField
				name="held"
				label="Held"
				type={type}
				value={value}
				onChange={setValue}
			/>
			<button type="button" onClick={() => setValue(first)}>
				Restore
			</button>
		</>
	);
}

test("an attribute row shows the change the caller restores under the same name", async () => {
	// Arrange
	renderWithQuery(
		<RestorableField
			type={{ kind: "attribute_changes", is_optional: false }}
			first={{ p_nom: { $scale: 2 } }}
		/>,
	);
	const row = screen.getByRole("group", { name: "p_nom" });
	await userEvent.click(within(row).getByRole("combobox", { name: /change/ }));
	await userEvent.click(await screen.findByRole("option", { name: "Add" }));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Restore" }));

	// Assert
	await waitFor(() =>
		expect(
			within(screen.getByRole("group", { name: "p_nom" })).getByRole(
				"combobox",
				{ name: /change/ },
			),
		).toHaveTextContent("$scale"),
	);
});

test("a reference whose variable is gone can still be cleared", async () => {
	// Arrange
	const onChange = vi.fn();
	renderWithQuery(
		<HeldField
			type={{ kind: "network_ref", is_optional: true }}
			first={{ $var: "base" }}
			onChange={onChange}
			references={[]}
		/>,
	);

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Held" }));
	await userEvent.click(await screen.findByRole("option", { name: "None" }));

	// Assert
	expect(onChange).toHaveBeenLastCalledWith(null);
});

test("a refused field marks and describes the control that takes focus", async () => {
	// Arrange and act
	renderWithQuery(
		<HeldField
			type={{ kind: "number", is_optional: false }}
			first={20}
			onChange={vi.fn()}
			refusal="p_nom takes a number above zero"
		/>,
	);

	// Assert
	const box = screen.getByRole("spinbutton", { name: "Held" });
	expect(box).toBeInvalid();
	expect(box).toHaveAccessibleDescription(/above zero/);
});

test("an expression parameter offers the component types of the workflow's framework", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Line", "lines"),
				componentTypeSummary("Link", "links"),
			]),
		),
	);
	renderWithQuery(
		<HeldField
			type={{ kind: "expression", is_optional: false }}
			first=""
			onChange={vi.fn()}
			framework="pypsa"
		/>,
	);

	// Act
	await userEvent.type(
		screen.getByRole("combobox", { name: "Held" }),
		"sum(Li",
	);

	// Assert
	expect(
		within(await screen.findByRole("listbox", { name: "Completions" }))
			.getAllByRole("option")
			.map((option) => option.firstChild?.textContent),
	).toEqual(["Line", "Link"]);
});
