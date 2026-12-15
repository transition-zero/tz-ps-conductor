import type { DragDropEventHandlers } from "@dnd-kit/react";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";
import { functionBlock, type Gap } from "@/features/workflows/form";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { act, renderWithRouter, screen } from "@/test/render";
import { server } from "@/test/server";
import {
	ADD_GAS,
	afterLoad,
	EACH_YEAR,
	SOLVE_CHECK,
	SOLVE_STEP,
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
	YEARS_STEP,
} from "@/test/workflows";

type Manager = NonNullable<
	ReturnType<typeof import("@dnd-kit/react").useDragDropManager>
>;

type DragEnd = Parameters<NonNullable<DragDropEventHandlers["onDragEnd"]>>[0];

// A pointer drag does not reach a drop in jsdom, which measures nothing, so a test drops
// through the provider's manager as the pointer sensor would.
const held: { manager?: Manager } = {};

vi.mock("@dnd-kit/react", async (importOriginal) => {
	const dnd = await importOriginal<typeof import("@dnd-kit/react")>();
	function Hold() {
		held.manager = dnd.useDragDropManager() ?? undefined;
		return null;
	}
	return {
		...dnd,
		DragDropProvider: ({
			children,
			...props
		}: ComponentProps<typeof dnd.DragDropProvider>) => (
			<dnd.DragDropProvider {...props}>
				<Hold />
				{children}
			</dnd.DragDropProvider>
		),
	};
});

const drop = (
	id: string,
	after: string | null,
	block: Gap["block"] = { owner: null, branch: "steps" },
) => {
	const end = {
		operation: {
			source: { id },
			target: { data: { gap: { block, after } } },
		},
		canceled: false,
	};
	act(() =>
		held.manager?.monitor.dispatch("dragend", end as unknown as DragEnd),
	);
};

const draftForm = () =>
	useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form;

test("moves a node dropped on a gap, and says so", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", afterLoad(SOLVE_STEP, YEARS_STEP)),
		),
	);
	await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/raise-gas",
	});
	await screen.findByRole("treeitem", { name: /step years$/ });

	// Act
	drop("solve", "years");

	// Assert
	expect(draftForm()?.steps.map((node) => "id" in node && node.id)).toEqual([
		"load",
		"years",
		"solve",
	]);
	expect(await screen.findByText("solve was moved.")).toBeInTheDocument();
});

test.each([
	{
		nodes: [SOLVE_STEP, SOLVE_CHECK],
		id: "solve",
		after: "check",
		says: "solve cannot move there: the condition of check reads it.",
	},
	{
		nodes: [SOLVE_STEP, YEARS_STEP, EACH_YEAR],
		id: "years",
		after: "each",
		says: "years cannot move there: the items of each read it.",
	},
	{
		nodes: [YEARS_STEP, SOLVE_STEP, EACH_YEAR],
		id: "solve",
		after: "each",
		says: "solve cannot move there: the start of each reads it.",
	},
])(
	"puts back a drop that leaves a frame reading what it cannot: $says",
	async ({ nodes, id, after, says }) => {
		// Arrange
		server.use(
			getGetWorkflowMockHandler(
				storedWorkflow("raise-gas", afterLoad(...nodes)),
			),
		);
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/raise-gas",
		});
		await screen.findByRole("treeitem", { name: new RegExp(` ${after}$`) });

		// Act
		drop(id, after);

		// Assert
		expect(await screen.findByText(says)).toBeVisible();
		expect(screen.getByText(`${id} was put back.`)).toBeInTheDocument();
		expect(draftForm()).toBeUndefined();
	},
);

const CHANGE: WorkflowNode = {
	kind: "step",
	id: "add-gas-change",
	step: "workflow.change",
};

const TWO_STEPS: WorkflowForm = {
	...TOP_UP_GAS,
	functions: [
		{
			...ADD_GAS,
			steps: [{ ...CHANGE, id: "add-gas-first" }, CHANGE],
		},
	],
};

test("announces a step dropped within a call as moved", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("top-up-gas", TWO_STEPS)),
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
	await renderWithRouter({
		initialLocation: "/projects/Demo/workflows/top-up-gas",
	});
	await screen.findAllByText(/head-start/);

	// Act
	drop("head-start/add-gas-change", null, functionBlock("add-gas"));

	// Assert
	expect(await screen.findByText(/was moved\./)).toBeVisible();
});
