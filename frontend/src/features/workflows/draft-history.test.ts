import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { describe, expect, test } from "vitest";
import {
	applyEdit,
	applyRedo,
	applyUndo,
	type DraftHistory,
	EMPTY_HISTORY,
} from "@/features/workflows/draft-history";
import type { WorkflowDraft } from "@/features/workflows/use-workflow-drafts";

const form = (name: string): WorkflowForm => ({
	name,
	variables: [],
	steps: [],
});

const rename = (name: string) => (held: WorkflowForm) => ({ ...held, name });

const start: WorkflowDraft = { form: form("a"), edits: 0 };

function edits(
	names: string[],
	coalesce?: string,
	at: (index: number) => number = (index) => index * 2000,
) {
	let state: [WorkflowDraft, DraftHistory] = [start, EMPTY_HISTORY];
	for (const [index, name] of names.entries())
		state =
			applyEdit(state[0], state[1], rename(name), coalesce, at(index)) ?? state;
	return state;
}

describe("draft history", () => {
	test("counts an edit and keeps the form before it", () => {
		// Act
		const [draft, history] = edits(["b"]);

		// Assert
		expect(draft).toEqual({ form: form("b"), edits: 1 });
		expect(history.past).toEqual([form("a")]);
	});

	test("folds edits with one key within 1.5 s into one undo step", () => {
		// Act
		const [draft, history] = edits(["b", "c"], "name", (index) =>
			index === 0 ? 0 : 1499,
		);

		// Assert
		expect(draft.edits).toBe(1);
		expect(draft.form).toEqual(form("c"));
		expect(history.past).toEqual([form("a")]);
	});

	test("drops the undo step when a burst of edits ends on its starting form", () => {
		// Act
		const [draft, history] = edits(["b", "a"], "name", (index) =>
			index === 0 ? 0 : 100,
		);

		// Assert
		expect(draft).toEqual({ form: form("a"), edits: 0 });
		expect(history.past).toEqual([]);
	});

	test("typing on after a burst returned to its start is a new undo step", () => {
		// Act
		const [draft, history] = edits(
			["b", "a", "c"],
			"name",
			(index) => index * 100,
		);

		// Assert
		expect(draft).toEqual({ form: form("c"), edits: 1 });
		expect(history.past).toEqual([form("a")]);
	});

	test.each([
		["after 1.5 s", "name", "name", 1500],
		["under another key", "name", "other", 10],
	])("starts a new undo step %s", (_, first, second, gap) => {
		// Arrange
		const [draft, history] =
			applyEdit(start, EMPTY_HISTORY, rename("b"), first, 0) ?? [];

		// Act
		const [next, after] =
			(draft &&
				history &&
				applyEdit(draft, history, rename("c"), second, gap)) ||
			[];

		// Assert
		expect(next?.edits).toBe(2);
		expect(after?.past).toEqual([form("a"), form("b")]);
	});

	test("drops the redo steps on a new edit", () => {
		// Arrange
		const [edited, history] = edits(["b", "c"]);
		const [undone, undoneHistory] = applyUndo(edited, history) ?? [];

		// Act
		const [, after] =
			(undone &&
				undoneHistory &&
				applyEdit(undone, undoneHistory, rename("d"), undefined, 0)) ||
			[];

		// Assert
		expect(after?.future).toEqual([]);
	});

	test("undo then redo returns the form and the count", () => {
		// Arrange
		const [edited, history] = edits(["b", "c"]);

		// Act
		const undone = applyUndo(edited, history);
		const redone = undone && applyRedo(...undone);

		// Assert
		expect(undone?.[0]).toEqual({ form: form("b"), edits: 1 });
		expect(redone?.[0]).toEqual({ form: form("c"), edits: 2 });
		expect(redone?.[1].future).toEqual([]);
	});

	test("keeps at most 100 undo steps", () => {
		// Act
		const [draft, history] = edits(
			Array.from({ length: 120 }, (_, index) => `n${index}`),
		);

		// Assert
		expect(draft.edits).toBe(120);
		expect(history.past).toHaveLength(100);
		expect(history.past[0]).toEqual(form("n19"));
	});

	test("ignores an edit that changes nothing", () => {
		// Act
		const applied = applyEdit(
			start,
			EMPTY_HISTORY,
			(held) => ({ ...held }),
			undefined,
			0,
		);

		// Assert
		expect(applied).toBeUndefined();
	});
});
