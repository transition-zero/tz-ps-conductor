import { describe, expect, it } from "vitest";
import {
	duplicateNode,
	findPlace,
	insertNode,
	listIds,
	moveNode,
	moveTo,
	ROOT,
	removeNode,
	renameNode,
	setArgument,
	wrapIn,
} from "@/features/workflows/form";
import { RAISE_GAS } from "@/test/demo/workflows";

describe("form edits", () => {
	it("keeps a loop's finished-when test after the step it followed", () => {
		const form = insertNode(
			RAISE_GAS,
			{ block: { owner: "raise-loop", branch: "body" }, index: 2 },
			{ kind: "step", id: "calc", step: "workflow.calculate" },
		);
		const loop = form.steps[1];
		expect(
			loop?.kind === "loop_until" &&
				loop.body.map((node) =>
					node.kind === "finished_when" ? "test" : node.id,
				),
		).toEqual(["solve", "test", "raise", "calc"]);
		const moved = moveNode(RAISE_GAS, "raise", -1);
		const body = moved.steps[1];
		expect(
			body?.kind === "loop_until" &&
				body.body.map((node) =>
					node.kind === "finished_when" ? "test" : node.id,
				),
		).toEqual(["raise", "solve", "test"]);
	});

	it("moves, removes and finds a node in its own block", () => {
		const moved = moveNode(RAISE_GAS, "solve", -1);
		expect(listIds(moved)).toEqual([
			"load",
			"raise-loop",
			"solve",
			"raise",
			"save",
		]);
		expect(findPlace(moved, "solve")).toEqual({
			block: { owner: "raise-loop", branch: "body" },
			index: 0,
		});
		expect(listIds(removeNode(RAISE_GAS, "raise-loop"))).toEqual([
			"load",
			"save",
		]);
		expect(moveNode(RAISE_GAS, "load", -1)).toEqual(RAISE_GAS);
	});

	it("renames a step and every read of its output", () => {
		const form = renameNode(RAISE_GAS, "solve", "solve-gas");
		const loop = form.steps[1];
		expect(listIds(form)).toContain("solve-gas");
		expect(loop?.kind === "loop_until" && loop.body[1]).toMatchObject({
			condition: { $output: "solve-gas", attributes: ["is_feasible"] },
		});
	});

	it("duplicates a frame with fresh ids that read each other", () => {
		const { form, id } = duplicateNode(RAISE_GAS, "raise-loop");
		expect(id).toBe("raise-loop-2");
		expect(listIds(form)).toEqual([
			"load",
			"raise-loop",
			"solve",
			"raise",
			"raise-loop-2",
			"solve-2",
			"raise-2",
			"save",
		]);
		expect(JSON.stringify(form.steps[2])).toContain('"$output":"solve-2"');
	});

	it("sets and clears a keyword, dropping an empty keywords object", () => {
		const added = setArgument(RAISE_GAS, "load", "title", "x", false);
		expect(added.steps[0]).toMatchObject({ keywords: { title: "x" } });
		const cleared = setArgument(added, "load", "title", undefined, false);
		expect(cleared.steps[0]).not.toHaveProperty("keywords");
		expect(
			insertNode(
				cleared,
				{ block: ROOT, index: 0 },
				{ kind: "step", id: "a", step: "s" },
			).steps[0],
		).toMatchObject({ id: "a" });
	});

	it("moves a node into another block, but never into itself", () => {
		const moved = moveTo(RAISE_GAS, "save", {
			block: { owner: "raise-loop", branch: "body" },
			index: 0,
		});
		expect(listIds(moved)).toEqual([
			"load",
			"raise-loop",
			"save",
			"solve",
			"raise",
		]);
		expect(
			moveTo(RAISE_GAS, "raise-loop", {
				block: { owner: "raise-loop", branch: "body" },
				index: 0,
			}),
		).toEqual(RAISE_GAS);
	});

	it("wraps a step in a new loop where it stood", () => {
		const { form, id } = wrapIn(RAISE_GAS, "load", "loop_until");
		expect(id).toBe("loop");
		expect(listIds(form)).toEqual([
			"loop",
			"load",
			"raise-loop",
			"solve",
			"raise",
			"save",
		]);
	});
});
