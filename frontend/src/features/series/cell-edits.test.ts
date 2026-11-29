import { expect, test } from "vitest";
import type { SeriesDraft } from "@/features/drafts/series-draft";
import { withCells } from "./cell-edits";

test("a cell is not written over a draft whose series rest on a digest-less axis of another length", () => {
	// Arrange
	const part: SeriesDraft = {
		baseVersion: "v7",
		baseAxis: { count: 5, first: "a", last: "e" },
		changes: {},
	};
	const at = { type: "generators", attribute: "p_max_pu", component: "g1" };

	// Act
	const written = withCells(
		part,
		at,
		{ "0": "1" },
		{
			count: 3,
			first: "a",
			last: "c",
			digest: "d",
		},
	);

	// Assert
	expect(written).toBe(part);
});
