import { expect, test } from "@playwright/test";
import { parseNotice } from "../src/notifications.ts";

test("keeps a notice's title, subtitle and body", () => {
	// Act
	const notice = parseNotice({
		title: "Solved base-2030",
		subtitle: "North Sea",
		body: "Took 4m 2s",
		extra: true,
	});

	// Assert
	expect(notice).toEqual({
		title: "Solved base-2030",
		subtitle: "North Sea",
		body: "Took 4m 2s",
	});
});

test("refuses anything that is not a notice", () => {
	// Act
	const refused = [
		undefined,
		"Solved",
		{ title: "Solved" },
		{ title: 1, body: "Took 4m 2s" },
		{ title: "Solved", subtitle: 2, body: "Took 4m 2s" },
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
