import type { WorkflowVariable } from "@tz-ps-composer/sdk/generated/model/workflowVariable";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent, within } from "#/test/render";
import { WorkflowVariablesPanel } from "./workflow-variables-panel";

function HeldPanel({
	first,
	onChange,
}: {
	first: WorkflowVariable[];
	onChange: (variables: WorkflowVariable[]) => void;
}) {
	const [variables, setVariables] = useState(first);
	return (
		<WorkflowVariablesPanel
			variables={variables}
			onChange={(next) => {
				setVariables(next);
				onChange(next);
			}}
		/>
	);
}

test("a variable keeps the focus while its name is typed", async () => {
	// Arrange
	const onChange = vi.fn();
	renderWithQuery(
		<HeldPanel first={[{ name: "base", type: "float" }]} onChange={onChange} />,
	);
	const name = screen.getByRole("textbox", { name: /name/ });
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "step_mw");

	// Assert
	expect(name).toHaveValue("step_mw");
	expect(name).toHaveFocus();
});

function RestorablePanel({ first }: { first: WorkflowVariable[] }) {
	const [variables, setVariables] = useState(first);
	return (
		<>
			<WorkflowVariablesPanel variables={variables} onChange={setVariables} />
			<button type="button" onClick={() => setVariables(first)}>
				Restore
			</button>
		</>
	);
}

test("a variable shows the type the caller restores under the same name", async () => {
	// Arrange
	renderWithQuery(
		<RestorablePanel first={[{ name: "base", type: "float" }]} />,
	);
	await userEvent.click(screen.getByRole("combobox", { name: /type/ }));
	await userEvent.click(await screen.findByRole("option", { name: "bool" }));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Restore" }));

	// Assert
	expect(screen.getByRole("combobox", { name: /type/ })).toHaveTextContent(
		"float",
	);
});

test("a variable added after a removal takes an id no other row holds", async () => {
	// Arrange
	const warned = vi.spyOn(console, "error").mockImplementation(() => {});
	renderWithQuery(<HeldPanel first={[]} onChange={vi.fn()} />);
	const add = screen.getByRole("button", { name: "Add a variable" });
	await userEvent.click(add);
	await userEvent.click(add);
	const first = screen.getByRole("group", { name: "new_variable" });
	await userEvent.click(within(first).getByRole("button", { name: "Remove" }));

	// Act
	await userEvent.click(add);

	// Assert
	expect(warned).not.toHaveBeenCalled();
});
