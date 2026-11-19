import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import {
	getListFrameworksMockHandler,
	getListWorkflowVariableTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { type ReactNode, Suspense, useState } from "react";
import { expect, test, vi } from "vitest";
import { framework, frameworkPage } from "#/test/fixtures";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { WorkflowVariablesPanel } from "./workflow-variables-panel";

// The panel reads the type catalog the server owns, so every caller gives it a
// boundary, as the editor page does.
function HeldBoundary({ children }: { children: ReactNode }) {
	return <Suspense fallback={<p>Loading</p>}>{children}</Suspense>;
}

function HeldPanel({
	first,
	onChange,
}: {
	first: WorkflowVariable[];
	onChange: (variables: WorkflowVariable[]) => void;
}) {
	const [variables, setVariables] = useState(first);
	return (
		<HeldBoundary>
			<WorkflowVariablesPanel
				variables={variables}
				onChange={(next) => {
					setVariables(next);
					onChange(next);
				}}
			/>
		</HeldBoundary>
	);
}

test("a variable keeps the focus while its name is typed", async () => {
	// Arrange
	const onChange = vi.fn();
	renderWithQuery(
		<HeldPanel first={[{ name: "base", type: "float" }]} onChange={onChange} />,
	);
	const name = await screen.findByRole("textbox", { name: /name/ });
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
			<HeldBoundary>
				<WorkflowVariablesPanel variables={variables} onChange={setVariables} />
			</HeldBoundary>
			<button type="button" onClick={() => setVariables(first)}>
				Restore
			</button>
		</>
	);
}

test("a variable shows the type the caller restores under the same name", async () => {
	// Arrange
	server.use(
		getListWorkflowVariableTypesMockHandler({
			items: [
				{ name: "float", label: "Number" },
				{ name: "bool", label: "True or false" },
			],
		}),
	);
	renderWithQuery(
		<RestorablePanel first={[{ name: "base", type: "float" }]} />,
	);
	await userEvent.click(await screen.findByRole("combobox", { name: /type/ }));
	await userEvent.click(
		await screen.findByRole("option", { name: "True or false" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Restore" }));

	// Assert
	expect(screen.getByRole("combobox", { name: /type/ })).toHaveTextContent(
		"Number",
	);
});

test("a variable added after a removal takes an id no other row holds", async () => {
	// Arrange
	const warned = vi.spyOn(console, "error").mockImplementation(() => {});
	renderWithQuery(<HeldPanel first={[]} onChange={vi.fn()} />);
	const add = await screen.findByRole("button", { name: "Add a variable" });
	await userEvent.click(add);
	await userEvent.click(add);
	const first = screen.getByRole("group", { name: "new_variable" });
	await userEvent.click(within(first).getByRole("button", { name: "Remove" }));

	// Act
	await userEvent.click(add);

	// Assert
	expect(warned).not.toHaveBeenCalled();
});

test("a variable's type shows the label the server gives, not the class name", async () => {
	// Arrange
	server.use(
		getListWorkflowVariableTypesMockHandler({
			items: [
				{ name: "NetworkRef", label: "Network" },
				{ name: "float", label: "Number" },
			],
		}),
	);

	// Act
	renderWithQuery(
		<HeldPanel
			first={[{ name: "base", type: "NetworkRef" }]}
			onChange={vi.fn()}
		/>,
	);

	// Assert
	// The label is read on its own element, and anchored: a plain string matches a part,
	// so "Network" would pass while the control still showed "NetworkRef".
	await waitFor(() =>
		expect(
			within(screen.getByRole("combobox", { name: /type/ })).getByText(
				/^Network$/,
			),
		).toBeVisible(),
	);
	await userEvent.click(screen.getByRole("combobox", { name: /type/ }));
	expect(
		(await screen.findAllByRole("option")).map((held) => held.textContent),
	).toEqual(["Network", "Number"]);
});

test("a network variable carries the framework the row shows", async () => {
	// Arrange
	const onChange = vi.fn();
	server.use(
		getListFrameworksMockHandler(frameworkPage([framework("pypsa")])),
		getListWorkflowVariableTypesMockHandler({
			items: [
				{ name: "float", label: "Number" },
				{ name: "NetworkRef", label: "Network" },
			],
		}),
	);
	renderWithQuery(
		<HeldPanel first={[{ name: "base", type: "float" }]} onChange={onChange} />,
	);

	// Act
	await userEvent.click(await screen.findByRole("combobox", { name: /type/ }));
	await userEvent.click(await screen.findByRole("option", { name: "Network" }));

	// Assert
	// The server refuses a network variable with no framework, so the row names one.
	await waitFor(() =>
		expect(onChange).toHaveBeenLastCalledWith([
			{ name: "base", type: "NetworkRef", framework: "pypsa" },
		]),
	);
	expect(
		await screen.findByRole("combobox", { name: /framework/ }),
	).toHaveTextContent("pypsa");
});

test("a variable that stops naming a network loses its framework", async () => {
	// Arrange
	const onChange = vi.fn();
	server.use(
		getListFrameworksMockHandler(frameworkPage([framework("pypsa")])),
		getListWorkflowVariableTypesMockHandler({
			items: [
				{ name: "float", label: "Number" },
				{ name: "NetworkRef", label: "Network" },
			],
		}),
	);
	renderWithQuery(
		<HeldPanel
			first={[{ name: "base", type: "NetworkRef", framework: "pypsa" }]}
			onChange={onChange}
		/>,
	);

	// Act
	await userEvent.click(await screen.findByRole("combobox", { name: /type/ }));
	await userEvent.click(await screen.findByRole("option", { name: "Number" }));

	// Assert
	await waitFor(() =>
		expect(onChange).toHaveBeenLastCalledWith([
			{ name: "base", type: "float" },
		]),
	);
	expect(screen.queryByRole("combobox", { name: /framework/ })).toBeNull();
});

test("a network variable names the framework the modeller picks", async () => {
	// Arrange
	const onChange = vi.fn();
	server.use(
		getListFrameworksMockHandler(
			frameworkPage([framework("pypsa"), framework("calliope")]),
		),
		getListWorkflowVariableTypesMockHandler({
			items: [{ name: "NetworkRef", label: "Network" }],
		}),
	);
	renderWithQuery(
		<HeldPanel
			first={[{ name: "base", type: "NetworkRef", framework: "pypsa" }]}
			onChange={onChange}
		/>,
	);

	// Act
	await userEvent.click(
		await screen.findByRole("combobox", { name: /framework/ }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: "calliope" }),
	);

	// Assert
	await waitFor(() =>
		expect(onChange).toHaveBeenLastCalledWith([
			{ name: "base", type: "NetworkRef", framework: "calliope" },
		]),
	);
});
