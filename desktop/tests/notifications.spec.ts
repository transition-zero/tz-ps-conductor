import { expect, test } from "@playwright/test";
import { parseNotice, solvePath } from "../src/notifications.ts";

const run = { project: "North Sea", name: "base-2030", id: "run-1" };

test("keeps a notice's title, body and run", () => {
	// Act
	const notice = parseNotice({
		title: "Solved base-2030",
		body: "Took 4m 2s",
		run: { ...run, extra: true },
		extra: true,
	});

	// Assert
	expect(notice).toEqual({
		title: "Solved base-2030",
		body: "Took 4m 2s",
		run,
	});
});

test("refuses anything that is not a notice", () => {
	// Act
	const refused = [
		undefined,
		"Solved",
		{ title: "Solved", body: "Took 4m 2s" },
		{ title: 1, body: "Took 4m 2s", run },
		{ title: "Solved", body: "Took 4m 2s", run: { ...run, id: 2 } },
	].map(parseNotice);

	// Assert
	expect(refused).toEqual([
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
	]);
});

test("a run's Solve page escapes its names", () => {
	// Act
	const path = solvePath({ project: "North Sea", name: "a/b", id: "run 1" });

	// Assert
	expect(path).toBe("/projects/North%20Sea/networks/a%2Fb/solve?run=run+1");
});
