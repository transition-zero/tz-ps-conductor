import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	getCheckWorkflowMockHandler,
	getGetWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { beforeEach, expect, test, vi } from "vitest";
import { functionBlock } from "@/features/workflows/form";
import { renderWithRouter, screen } from "@/test/render";
import { server } from "@/test/server";
import {
	ADD_GAS,
	storedWorkflow,
	TOP_UP_GAS,
	TOP_UP_GAS_SIGNATURES,
} from "@/test/workflows";

type Monitor = { onDragEnd?: (event: unknown) => void };

const monitors = vi.hoisted(() => ({ held: [] as Monitor[] }));

// A pointer drag cannot run in jsdom, so the test ends one by calling the monitors.
vi.mock("@dnd-kit/react", async (original) => {
	const actual = await original<typeof import("@dnd-kit/react")>();
	return {
		...actual,
		useDragDropMonitor: (monitor: Monitor) => {
			monitors.held.push(monitor);
		},
	};
});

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

beforeEach(() => {
	monitors.held = [];
	server.use(
		getGetWorkflowMockHandler(storedWorkflow("top-up-gas", TWO_STEPS)),
		getCheckWorkflowMockHandler({
			code: "# checked",
			refusal: null,
			functions: TOP_UP_GAS_SIGNATURES,
		}),
	);
});

test("announces a step dropped within a call as moved", async () => {
	// Arrange
	renderWithRouter({
		initialLocation: "/projects/Demo/workflows/top-up-gas",
	});
	await screen.findAllByText(/head-start/);

	// Act
	for (const monitor of monitors.held)
		monitor.onDragEnd?.({
			canceled: false,
			operation: {
				source: { id: "head-start/add-gas-change" },
				target: {
					data: { gap: { block: functionBlock("add-gas"), after: null } },
				},
			},
		});

	// Assert
	expect(await screen.findByText(/was moved\./)).toBeVisible();
});
