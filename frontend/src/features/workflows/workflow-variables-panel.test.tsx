import type { WorkflowVariable } from "@tz-ps-composer/sdk/generated/model/workflowVariable";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent } from "#/test/render";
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
