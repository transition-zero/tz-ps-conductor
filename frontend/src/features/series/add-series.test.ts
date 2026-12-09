import { beforeEach, expect, test } from "vitest";
import { editField } from "@/features/drafts/draft";
import {
	removeSeries,
	type SeriesAddress,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import {
	draftsSettled,
	loadDraft,
	readDraftRecord,
	updateDraft,
	updateSeries,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { addSeries, withSeriesAs } from "@/features/series/add-series";
import { abortIndexedDbCommits, holdIndexedDbWrites } from "@/test/indexed-db";
import "@/i18n";
import { withoutWebLocks } from "@/test/web-locks";

const G1 = { type: "generators", name: "g1" };
const AT: SeriesAddress = {
	type: "generators",
	attribute: "p_max_pu",
	component: "g1",
};

const withCells =
	(cells: Record<string, string>) =>
	(part: SeriesDraft, at: SeriesAddress): SeriesDraft => ({
		...part,
		changes: { [at.type]: { [at.attribute]: { [at.component]: cells } } },
	});

// These write with no claim of the draft, as a tab without Web Locks does.
beforeEach(() => {
	withoutWebLocks();
});

test("undoing an edit made after a refused write that emptied the series part keeps the series the refused write removed", async () => {
	// Arrange
	await loadDraft("p", "n");
	const undo = useDraftUndo.getState();
	undo.undoable("p", "n", () =>
		updateSeries("p", "n", "v7", AT, withCells({ "0": "0.5" })),
	);
	await draftsSettled();
	const heal = abortIndexedDbCommits();
	const release = holdIndexedDbWrites();
	let removal: number | undefined;
	undo.undoable(
		"p",
		"n",
		() => {
			removal = updateSeries(
				"p",
				"n",
				"v7",
				AT,
				(part, at) => removeSeries(part, at, false),
				(outcome) => {
					if (outcome === "refused")
						useDraftUndo
							.getState()
							.dropStep("p", "n", removal, (laters, before, now) =>
								withSeriesAs(laters, before, now, AT),
							);
				},
			);
			return removal;
		},
		true,
	);
	undo.undoable("p", "n", () =>
		updateDraft("p", "n", "v7", (draft) =>
			editField(draft, G1, "p_nom", 20, undefined),
		),
	);

	// Act
	release();
	await draftsSettled();
	heal();
	updateSeries("p", "n", "v7", AT, (part) => part);
	await draftsSettled();
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();

	// Assert
	expect(readDraftRecord("p", "n")?.series).toEqual({
		generators: { p_max_pu: { g1: { "0": "0.5" } } },
	});
});

const withCell =
	(index: string, text: string) =>
	(part: SeriesDraft, at: SeriesAddress): SeriesDraft => ({
		...part,
		changes: {
			[at.type]: {
				[at.attribute]: {
					[at.component]: {
						...part.changes[at.type]?.[at.attribute]?.[at.component],
						[index]: text,
					},
				},
			},
		},
	});

test("undoing the last of two edits made to a series after a refused write to it does not take the first back too", async () => {
	// Arrange
	await loadDraft("p", "n");
	const undo = useDraftUndo.getState();
	undo.undoable("p", "n", () =>
		updateDraft("p", "n", "v7", (draft) =>
			editField(draft, G1, "p_nom", 20, undefined),
		),
	);
	await draftsSettled();
	const heal = abortIndexedDbCommits();
	const release = holdIndexedDbWrites();
	let refused: number | undefined;
	undo.undoable("p", "n", () => {
		refused = updateSeries(
			"p",
			"n",
			"v7",
			AT,
			withCell("0", "r"),
			(outcome) => {
				if (outcome === "refused")
					useDraftUndo
						.getState()
						.dropStep("p", "n", refused, (laters, before, now) =>
							withSeriesAs(laters, before, now, AT),
						);
			},
		);
		return refused;
	});
	undo.undoable("p", "n", () =>
		updateSeries("p", "n", "v7", AT, withCell("1", "a")),
	);
	undo.undoable("p", "n", () =>
		updateSeries("p", "n", "v7", AT, withCell("2", "b")),
	);
	release();
	await draftsSettled();
	heal();
	updateSeries("p", "n", "v7", AT, (part) => part);
	await draftsSettled();

	// Act
	useDraftUndo.getState().undo("p", "n");
	await draftsSettled();

	// Assert
	expect(readDraftRecord("p", "n")?.series).toMatchObject({
		generators: { p_max_pu: { g1: { "1": "a" } } },
	});
});

test("Add series writes nothing into a draft whose series rest on another time axis, though that axis was kept with no digest", async () => {
	// Arrange
	await loadDraft("p", "n");
	updateSeries("p", "n", "v7", { ...AT, component: "g2" }, (part, at) => ({
		...withCells({ "0": "0.5" })(part, at),
		baseAxis: { count: 5, first: "a", last: "e" },
	}));
	await draftsSettled();
	let skipped: boolean | undefined;

	// Act
	addSeries("p", "n", "v7", AT, ["a", "b", "c"], 1, (_, wasSkipped) => {
		skipped = wasSkipped;
	});
	await draftsSettled();

	// Assert
	expect(skipped).toBe(true);
	expect(readDraftRecord("p", "n")?.values).toBeUndefined();
});

test("a series is not added over a draft whose series rest on a digest-less axis of another length", async () => {
	// Arrange
	await loadDraft("p", "axis");
	updateSeries("p", "axis", "v7", AT, (part, at) => ({
		...withCells({ "0": "0.5" })(part, at),
		baseAxis: { count: 5, first: "a", last: "e" },
	}));
	await draftsSettled();
	const added: boolean[] = [];

	// Act
	addSeries(
		"p",
		"axis",
		"v7",
		{ ...AT, component: "g2" },
		["a", "b", "c"],
		1,
		(outcome, skipped) => added.push(outcome === "stored" && !skipped),
	);
	await draftsSettled();

	// Assert
	expect(added).toEqual([false]);
	expect(
		readDraftRecord("p", "axis")?.values?.generators?.p_max_pu?.g2,
	).toBeUndefined();
});

test("Add series from a NaN static value is stored, and is not reported as lost", async () => {
	// Arrange
	await loadDraft("p", "n");

	// Act
	const lost = await new Promise<boolean | undefined>((resolve) => {
		addSeries("p", "n", "v7", AT, ["a", "b", "c"], "NaN", (_o, _s, _r, gone) =>
			resolve(gone),
		);
	});

	// Assert
	expect(lost).toBe(false);
	expect(
		readDraftRecord("p", "n")?.values?.generators?.p_max_pu?.g1,
	).toHaveLength(3);
});
