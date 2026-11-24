import { describe, expect, it } from "vitest";
import { useWorkflowDraft } from "@/features/workflows/use-workflow-draft";
import { buildDemoHandlers } from "@/test/demo/handlers";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";

describe("building a loop in the editor", () => {
	it("adds a loop, a step in its body and its until-test, all from the canvas", async () => {
		server.use(...buildDemoHandlers());
		useWorkflowDraft
			.getState()
			.reset(
				"Demo/built",
				{ name: "built", variables: [], steps: [] },
				undefined,
			);
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/built",
		});

		await user.click(await screen.findByRole("button", { name: "Add a step" }));
		await user.type(
			await screen.findByRole("combobox", { name: "Find a step" }),
			"loop",
		);
		await user.keyboard("{Enter}");
		const loop = await screen.findByRole("treeitem", {
			name: "loop_until loop",
		});
		expect(
			within(loop).getByRole("button", { name: "Finished when" }),
		).toHaveTextContent("needs a test");

		// The loop body's own + comes before the workflow's, at the foot of the column.
		const [inBody] = screen.getAllByRole("button", { name: "Add a step" });
		if (inBody === undefined) throw new Error("no + in the loop body");
		await user.click(inBody);
		await user.type(
			await screen.findByRole("combobox", { name: "Find a step" }),
			"solve",
		);
		await user.keyboard("{Enter}");
		await screen.findByRole("treeitem", { name: "Solve step solve" });

		await user.click(
			within(loop).getByRole("button", { name: "Finished when" }),
		);
		await user.click(
			await screen.findByRole("menuitem", { name: "solve.is_feasible" }),
		);

		const form = useWorkflowDraft.getState().drafts["Demo/built"]?.form;
		const body =
			form?.steps[0]?.kind === "loop_until" ? form.steps[0].body : [];
		expect(body.map((node) => node.kind)).toEqual(["step", "finished_when"]);
		expect(body[1]).toMatchObject({
			condition: { $output: "solve", attributes: ["is_feasible"] },
		});
	});
});
