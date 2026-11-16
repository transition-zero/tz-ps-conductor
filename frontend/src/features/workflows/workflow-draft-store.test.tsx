import { expect, test } from "vitest";
import { fireEvent, renderWithQuery, screen } from "#/test/render";
import { draftKey, useWorkflowDraft } from "./workflow-draft-store";

function HeldSteps() {
	const draft = useWorkflowDraft("Demo", "new");
	return <p>{`steps: ${draft?.workflow.steps.length ?? 0}`}</p>;
}

test("a draft another tab wrote reaches the reader of this one", async () => {
	// Arrange
	const key = draftKey("Demo", "new");
	localStorage.removeItem(key);
	renderWithQuery(<HeldSteps />);

	// Act
	localStorage.setItem(
		key,
		JSON.stringify({
			workflow: {
				name: "new",
				variables: [],
				steps: [{ kind: "step", id: "solve", step: "workflow.solve" }],
			},
			layout: {},
		}),
	);
	fireEvent(window, new StorageEvent("storage", { key }));

	// Assert
	expect(await screen.findByText("steps: 1")).toBeVisible();
});
