import { afterEach, describe, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	buildDraftKey,
	isWorkflowName,
	listProjectDrafts,
	suggestWorkflowName,
} from "@/features/workflows/utils";

const form = (name: string) => ({ name, variables: [], steps: [] });

afterEach(() => localStorage.clear());

describe("useWorkflowDrafts", () => {
	test("creates an empty draft with no version", () => {
		// Act
		useWorkflowDrafts
			.getState()
			.reset(buildDraftKey("Demo", "raise-gas"), form("raise-gas"));

		// Assert
		expect(useWorkflowDrafts.getState().drafts["Demo/raise-gas"]).toEqual({
			form: form("raise-gas"),
			baseVersionId: undefined,
			edits: 0,
		});
	});

	test("keeps drafts apart by project", () => {
		// Arrange
		const { reset } = useWorkflowDrafts.getState();
		reset(buildDraftKey("Demo", "raise-gas"), form("raise-gas"));
		reset(buildDraftKey("Other", "raise-gas"), form("raise-gas"));

		// Act
		const { drafts } = useWorkflowDrafts.getState();

		// Assert
		expect(listProjectDrafts(drafts, "Demo").map((d) => d.name)).toEqual([
			"raise-gas",
		]);
		expect(listProjectDrafts(drafts, "Nowhere")).toEqual([]);
	});

	test("discards a draft", () => {
		// Arrange
		const key = buildDraftKey("Demo", "raise-gas");
		useWorkflowDrafts.getState().reset(key, form("raise-gas"));

		// Act
		useWorkflowDrafts.getState().discard(key);

		// Assert
		expect(useWorkflowDrafts.getState().drafts).toEqual({});
	});

	test("keeps a draft across a reload", async () => {
		// Arrange
		const key = buildDraftKey("Demo", "raise-gas");
		useWorkflowDrafts.getState().reset(key, form("raise-gas"), "v1");
		const stored = localStorage.getItem("conductor.workflow-drafts") ?? "";
		useWorkflowDrafts.setState({ drafts: {} });
		localStorage.setItem("conductor.workflow-drafts", stored);

		// Act
		await useWorkflowDrafts.persist.rehydrate();

		// Assert
		expect(useWorkflowDrafts.getState().drafts[key]?.baseVersionId).toBe("v1");
	});
});

describe("workflow names", () => {
	test("suggests new-workflow, then new-workflow-2", () => {
		expect(suggestWorkflowName(new Set())).toBe("new-workflow");
		expect(suggestWorkflowName(new Set(["new-workflow"]))).toBe(
			"new-workflow-2",
		);
	});

	test("refuses new and names outside the rule", () => {
		expect(isWorkflowName("raise-gas")).toBe(true);
		for (const name of ["new", "Raise", "raise gas", "..", "1a", ""])
			expect(isWorkflowName(name)).toBe(false);
	});
});
