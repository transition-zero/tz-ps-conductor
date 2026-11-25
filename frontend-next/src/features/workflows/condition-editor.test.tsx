import { describe, expect, it } from "vitest";
import { useWorkflowDraft } from "@/features/workflows/use-workflow-draft";
import { buildDemoHandlers } from "@/test/demo/handlers";
import { renderWithRouter, screen, userEvent } from "@/test/render";
import { server } from "@/test/server";

const calc = { $output: "calc" };

describe("a loop's test", () => {
	it("compares a step's output with what it gave in the pass before", async () => {
		// Arrange
		server.use(...buildDemoHandlers());
		useWorkflowDraft.getState().reset(
			"Demo/settles",
			{
				name: "settles",
				variables: [],
				steps: [
					{
						kind: "loop_until",
						id: "loop",
						max_passes: 10,
						on_limit: "stop",
						body: [
							{
								kind: "step",
								id: "calc",
								step: "workflow.calculate",
								keywords: { expression: "1" },
							},
							{
								kind: "finished_when",
								condition: {
									$compare: { left: calc, operator: "<", right: 5 },
								},
								value: null,
							},
						],
					},
				],
			},
			undefined,
		);
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/settles",
		});

		// Act
		await user.click(
			await screen.findByRole("button", {
				name: "or with its value in the pass before",
			}),
		);

		// Assert
		const form = useWorkflowDraft.getState().drafts["Demo/settles"]?.form;
		const loop = form?.steps[0];
		expect(loop?.kind === "loop_until" && loop.body[1]).toMatchObject({
			condition: {
				$compare: { left: calc, operator: "<", right: { $previous: calc } },
			},
		});
		expect(
			screen.getByRole("button", {
				name: "Compare Finished when with a number instead",
			}),
		).toHaveTextContent("its value in the pass before");
	});
});
