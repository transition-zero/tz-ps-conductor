import type { WorkflowStepValueType } from "@tz-ps-composer/sdk/generated/model/workflowStepValueType";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent, within } from "#/test/render";
import { StepValueField } from "./step-value-field";

// The field is controlled, so the test holds the value as the side panel will.
function HeldField({
	type,
	first,
	onChange,
}: {
	type: WorkflowStepValueType;
	first: unknown;
	onChange: (value: unknown) => void;
}) {
	const [value, setValue] = useState(first);
	return (
		<StepValueField
			name="held"
			label="Held"
			type={type}
			value={value}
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
