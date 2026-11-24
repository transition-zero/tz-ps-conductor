import { describe, expect, it } from "vitest";
import { setArgument } from "@/features/workflows/form";
import { useWorkflowDraft } from "@/features/workflows/use-workflow-draft";
import { RAISE_GAS } from "@/test/demo/workflows";

const KEY = "Demo/raise-gas";

describe("the workflow draft", () => {
	it("counts edits, undoes and redoes them", () => {
		const draft = useWorkflowDraft.getState();
		draft.open(KEY, RAISE_GAS, "v1");
		draft.edit(KEY, (form) => setArgument(form, "load", "title", "a", false));
		draft.edit(KEY, (form) => setArgument(form, "load", "title", "b", false));
		expect(useWorkflowDraft.getState().drafts[KEY]?.edits).toBe(2);
		useWorkflowDraft.getState().undo(KEY);
		expect(
			useWorkflowDraft.getState().drafts[KEY]?.form.steps[0],
		).toMatchObject({
			keywords: { title: "a" },
		});
		useWorkflowDraft.getState().redo(KEY);
		expect(
			useWorkflowDraft.getState().drafts[KEY]?.form.steps[0],
		).toMatchObject({
			keywords: { title: "b" },
		});
	});

	it("keeps typing in one field as one undo step", () => {
		const draft = useWorkflowDraft.getState();
		draft.open(KEY, RAISE_GAS, "v1");
		for (const text of ["g", "ga", "gas"])
			useWorkflowDraft
				.getState()
				.edit(
					KEY,
					(form) => setArgument(form, "raise", "name", text, false),
					"raise:name",
				);
		expect(useWorkflowDraft.getState().drafts[KEY]?.past).toHaveLength(1);
		useWorkflowDraft.getState().undo(KEY);
		expect(useWorkflowDraft.getState().drafts[KEY]?.form).toEqual(RAISE_GAS);
	});
});
