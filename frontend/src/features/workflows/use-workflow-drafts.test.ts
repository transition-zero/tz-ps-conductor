import { describe, expect, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";

const form = (name: string) => ({ name, variables: [], steps: [] });

const KEY = "conductor:workflow-drafts";

describe("useWorkflowDrafts", () => {
	test("creates an empty draft with no version", () => {
		// Act
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));

		// Assert
		expect(useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]).toEqual({
			form: form("raise-gas"),
			edits: 0,
		});
	});

	test("never writes over a draft the name already has", () => {
		// Arrange
		const { create } = useWorkflowDrafts.getState();
		create("Demo", "raise-gas", form("raise-gas"));

		// Act
		const created = create("Demo", "raise-gas", form("other"));

		// Assert
		expect(created).toBe(false);
		expect(
			useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.form,
		).toEqual(form("raise-gas"));
	});

	test("keeps the drafts of a project named a/b apart from project a's", () => {
		// Arrange
		const { create } = useWorkflowDrafts.getState();
		create("a/b", "c", form("c"));
		create("a", "b-c", form("b-c"));

		// Act
		const { drafts } = useWorkflowDrafts.getState();

		// Assert
		expect(Object.keys(drafts.a ?? {})).toEqual(["b-c"]);
		expect(Object.keys(drafts["a/b"] ?? {})).toEqual(["c"]);
	});

	test("discards a draft", () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));

		// Act
		useWorkflowDrafts.getState().discard("Demo", "raise-gas");

		// Assert
		expect(useWorkflowDrafts.getState().drafts).toEqual({});
	});

	test("keeps a draft across a reload", async () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		const stored = localStorage.getItem(KEY) ?? "";
		useWorkflowDrafts.setState({ drafts: {} });
		localStorage.setItem(KEY, stored);

		// Act
		await useWorkflowDrafts.persist.rehydrate();

		// Assert
		expect(
			useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"],
		).toBeDefined();
	});

	test("reads the draft another tab wrote", async () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		const other = {
			state: {
				drafts: {
					Demo: {
						"raise-gas": { form: form("raise-gas"), edits: 0 },
						sweep: { form: form("sweep"), edits: 0 },
					},
				},
			},
			version: 0,
		};
		localStorage.setItem(KEY, JSON.stringify(other));

		// Act
		window.dispatchEvent(
			new StorageEvent("storage", {
				key: KEY,
				newValue: JSON.stringify(other),
				storageArea: localStorage,
			}),
		);

		// Assert
		await expect
			.poll(() => Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {}))
			.toEqual(["raise-gas", "sweep"]);
	});
});
