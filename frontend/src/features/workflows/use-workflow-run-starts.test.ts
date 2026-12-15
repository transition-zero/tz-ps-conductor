import { expect, test } from "vitest";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";

// Through the editor, the second failure cancels the read in flight; one already
// answered can still land between that failure's keep and the cancel.
test("keeps the key a start's second failure kept past a read sent after its first", () => {
	// Arrange
	const sent = JSON.stringify(["Demo", "raise-gas", "v7", {}]);
	const starts = useWorkflowRunStarts.getState();
	const key = starts.keyFor(sent);
	starts.keep(sent, key);
	const read = starts.keptFor("Demo", "raise-gas");
	starts.keep(sent, starts.keyFor(sent));

	// Act
	starts.forget(read);

	// Assert
	expect(useWorkflowRunStarts.getState().keyFor(sent)).toBe(key);
});
