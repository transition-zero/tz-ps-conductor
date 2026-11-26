import type {
	ConstraintCheckProblem,
	NetworkDerivedValues,
} from "@tz-ps-conductor/sdk/generated/model";
import { getCheckNetworkDerivedValuesMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { beforeEach, expect, test, vi } from "vitest";
import { FormulaPanel } from "@/features/visualisation/formula-panel";
import type { Formula } from "@/features/visualisation/utils";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

let checked: string[];
let problems: (expression: string) => ConstraintCheckProblem[];

beforeEach(() => {
	checked = [];
	problems = () => [];
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as NetworkDerivedValues;
			const expression = body.derived_values[0]?.expression ?? "";
			checked.push(expression);
			return {
				derived_values: [{ name: "formula", problems: problems(expression) }],
			};
		}),
	);
});

const CURTAILMENT: Formula = {
	name: "Curtailment",
	expression: "curtailment(Generator)",
	unit: "MWh",
	over_time: "sum",
};

function open(formula?: Formula, readOnly = false) {
	const onApply = vi.fn();
	const result = renderWithQuery(
		<FormulaPanel
			project="gb"
			name="zonal"
			version="v7"
			open
			formula={formula}
			readOnly={readOnly}
			onOpenChange={() => {}}
			onApply={onApply}
		/>,
	);
	return { ...result, onApply };
}

const expression = () => screen.getByRole("textbox", { name: "Expression" });
const apply = () => screen.getByRole("button", { name: "Apply to chart" });

test("Write a formula… opens the panel empty, with Apply to chart off", async () => {
	// Act
	open();

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New formula" }),
	).toBeInTheDocument();
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("");
	expect(expression()).toHaveValue("");
	expect(apply()).toBeDisabled();
});

test("Edit formula opens the panel on the card's formula", async () => {
	// Act
	open(CURTAILMENT);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Edit formula" }),
	).toBeInTheDocument();
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
		"Curtailment",
	);
	expect(expression()).toHaveValue("curtailment(Generator)");
	expect(screen.getByRole("textbox", { name: "Unit" })).toHaveValue("MWh");
	expect(
		screen.getByRole("button", { name: "Sum", pressed: true }),
	).toBeInTheDocument();
});

test("the expression is checked once typing pauses", async () => {
	// Arrange
	open();
	const user = userEvent.setup();

	// Act
	await user.type(
		await screen.findByRole("textbox", { name: "Expression" }),
		"Generator.p",
	);

	// Assert
	await waitFor(() => expect(checked).toEqual(["Generator.p"]));
});

test("an error keeps Apply to chart off, and shows the language's message with its place marked", async () => {
	// Arrange
	problems = () => [
		{
			severity: "error",
			message: "Generator has no attribute p_nomm.",
			position: 10,
			end: 16,
		},
	];
	open();
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Name" }),
		"Capacity",
	);

	// Act
	await userEvent.type(expression(), "Generator.p_nomm");

	// Assert
	expect(
		await screen.findByText("Generator has no attribute p_nomm."),
	).toBeInTheDocument();
	const mark = document.querySelector("mark");
	expect(mark).toHaveTextContent(/^p_nomm$/);
	expect(mark?.parentElement).not.toHaveClass("truncate");
	expect(apply()).toBeDisabled();
});

test("a warning leaves Apply to chart on, and Apply hands the formula over", async () => {
	// Arrange
	problems = () => [
		{
			severity: "warning",
			message: "Some generators have no efficiency.",
			position: null,
			end: null,
		},
	];
	const { onApply } = open();
	const user = userEvent.setup();
	await user.type(
		await screen.findByRole("textbox", { name: "Name" }),
		"Emissions",
	);
	await user.type(expression(), "supply(Generator)");
	await user.type(screen.getByRole("textbox", { name: "Unit" }), "t");
	await user.click(screen.getByRole("button", { name: "Average" }));
	expect(
		await screen.findByText("Some generators have no efficiency."),
	).toBeInTheDocument();
	await waitFor(() => expect(apply()).toBeEnabled());

	// Act
	await user.click(apply());

	// Assert
	expect(onApply).toHaveBeenCalledWith({
		name: "Emissions",
		expression: "supply(Generator)",
		unit: "t",
		over_time: "mean",
	});
});

test("an earlier version's panel shows the formula read-only, with no check and no Apply", async () => {
	// Act
	open(CURTAILMENT, true);

	// Assert
	await screen.findByRole("dialog", { name: "Formula" });
	expect(expression()).toHaveValue("curtailment(Generator)");
	expect(expression()).toHaveAttribute("readonly");
	expect(
		screen.queryByRole("button", { name: "Apply to chart" }),
	).not.toBeInTheDocument();
	await new Promise((resolve) => setTimeout(resolve, 500));
	expect(checked).toEqual([]);
});

test("the formula panel has no accessibility violations", async () => {
	// Arrange
	open(CURTAILMENT);
	await waitFor(() => expect(apply()).toBeEnabled());

	// Assert
	expect((await axe.run(document.body)).violations).toEqual([]);
});

test("the check is asked again for another version, and a read-only panel shows no verdict it holds", async () => {
	// Arrange
	const props = {
		project: "gb",
		name: "zonal",
		open: true,
		formula: CURTAILMENT,
		onOpenChange: () => {},
		onApply: () => {},
	};
	const { rerender } = renderWithQuery(
		<FormulaPanel {...props} version="v7" readOnly={false} />,
	);
	await screen.findByText("Checks out");

	// Act
	rerender(<FormulaPanel {...props} version="v8" readOnly={false} />);
	await waitFor(() => expect(checked).toHaveLength(2));
	rerender(<FormulaPanel {...props} version="v8" readOnly />);

	// Assert
	expect(screen.queryByText("Checks out")).toBeNull();
});

test("the check's verdict is announced in one polite region, and the editable fields are required", async () => {
	// Arrange
	open(CURTAILMENT);
	const region = await screen.findByRole("status");

	// Assert
	expect(region).toHaveAttribute("aria-live", "polite");
	await within(region).findByText("Checks out");
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute(
		"aria-required",
		"true",
	);
	expect(expression()).toHaveAttribute("aria-required", "true");
});

test("a read-only panel requires nothing", async () => {
	// Act
	open(CURTAILMENT, true);

	// Assert
	await screen.findByRole("dialog", { name: "Formula" });
	expect(expression()).not.toHaveAttribute("aria-required");
});

test("the panel's fields scroll inside a scroll area", async () => {
	// Act
	open(CURTAILMENT);

	// Assert
	const dialog = await screen.findByRole("dialog", { name: "Edit formula" });
	expect(
		dialog.querySelector('[data-slot="scroll-area"]')?.contains(expression()),
	).toBe(true);
});
