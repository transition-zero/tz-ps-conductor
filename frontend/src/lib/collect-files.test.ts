import { expect, test } from "vitest";
import { chosenFolder, directory, droppedEntries, fakeFile } from "#/test/drop";
import { collectFiles, countLeftOut } from "./collect-files";

const KEEP = { extensions: [".json", ".csv"] };

test("a dropped folder of more than 100 entries gives every kept file", async () => {
	// Arrange
	const many = Array.from({ length: 150 }, (_, n) => fakeFile(`row_${n}.json`));
	const entries = droppedEntries(
		directory("rows", [...many, directory("more", [fakeFile("last.csv")])]),
	);

	// Act
	const collected = await collectFiles({ kind: "dropped", entries }, KEEP);

	// Assert
	expect(collected.root).toBe("rows");
	expect(collected.files).toHaveLength(151);
	expect(collected.files.map((kept) => kept.path)).toContain("more/last.csv");
});

test("a chosen folder keeps the given extensions in any case, below its own name, and counts the rest", async () => {
	// Arrange
	const files = chosenFolder(
		directory("data", [
			fakeFile("a.JSON"),
			fakeFile("readme.md"),
			fakeFile("notes.txt"),
			fakeFile("other.txt"),
			fakeFile("Makefile"),
			fakeFile(".DS_Store"),
			directory(".git", [fakeFile("index.json")]),
			directory("2030", [
				fakeFile("b.csv"),
				directory(".ipynb_checkpoints", [fakeFile("b-checkpoint.csv")]),
			]),
		]),
	);

	// Act
	const collected = await collectFiles({ kind: "chosen", files }, KEEP);

	// Assert
	expect(collected.root).toBe("data");
	expect(collected.files.map((kept) => kept.path)).toEqual([
		"a.JSON",
		"2030/b.csv",
	]);
	expect(countLeftOut(collected.leftOut)).toEqual([
		{ kind: "hidden", count: 3 },
		{ kind: ".txt", count: 2 },
		{ kind: ".md", count: 1 },
		{ kind: "", count: 1 },
	]);
	expect(collected.leftOut.map((left) => left.path)).toContain(
		"2030/.ipynb_checkpoints/b-checkpoint.csv",
	);
});

test("a drop of several items keeps each top folder's name in the paths", async () => {
	// Arrange
	const entries = droppedEntries(
		directory("a", [fakeFile("x.csv")]),
		directory("b", [fakeFile("x.csv")]),
		fakeFile("loose.json"),
	);

	// Act
	const collected = await collectFiles({ kind: "dropped", entries }, KEEP);

	// Assert
	expect(collected.root).toBeUndefined();
	expect(collected.files.map((kept) => kept.path)).toEqual([
		"a/x.csv",
		"b/x.csv",
		"loose.json",
	]);
});
