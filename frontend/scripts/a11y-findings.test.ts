import type { Result } from "lighthouse";
import { describe, expect, it } from "vitest";
import {
	collect,
	type Failure,
	type Issue,
	planIssue,
	report,
} from "./a11y-findings.ts";

type Audit = {
	scoreDisplayMode: string;
	score: number | null;
	selector?: string;
};

function lhr(audits: Record<string, Audit>): Result {
	return {
		categories: {
			accessibility: { auditRefs: Object.keys(audits).map((id) => ({ id })) },
		},
		audits: Object.fromEntries(
			Object.entries(audits).map(([id, audit]) => [
				id,
				{
					id,
					title: `${id} title`,
					scoreDisplayMode: audit.scoreDisplayMode,
					score: audit.score,
					errorMessage: "it broke",
					details: {
						items: audit.selector
							? [{ node: { selector: audit.selector } }]
							: [],
					},
				},
			]),
		),
	} as unknown as Result;
}

function audited(...results: Result[]): Map<string, Failure> {
	const failures = new Map<string, Failure>();
	for (const result of results) collect(failures, result, "/projects", "light");
	return failures;
}

const run = { sha: "abc123", url: "https://example.test/runs/1" };

function trackedIssue(failing: string[]): Issue {
	return {
		number: 7,
		body: (planIssue([], failing, "report\n", run) as { body: string }).body,
	};
}

describe("the accessibility audit's findings", () => {
	it("reports a clean audit when every binary audit passes", () => {
		// Arrange
		const result = lhr({
			"color-contrast": { scoreDisplayMode: "binary", score: 1 },
		});

		// Act
		const failures = audited(result);

		// Assert
		expect([...failures.keys()]).toEqual([]);
		expect(report(["/projects", "/x (hovered)"], failures)).toContain(
			"**No accessibility audit fails.**",
		);
	});

	it("reports a failing binary audit with its page, theme and selector", () => {
		// Arrange
		const result = lhr({
			"target-size": {
				scoreDisplayMode: "binary",
				score: 0,
				selector: "main > div.flex > button.rounded-sm",
			},
		});

		// Act
		const markdown = report(["/projects", "/x (hovered)"], audited(result));

		// Assert
		expect(markdown).toContain("**1 audits fail, on 1 of the 2 audited.**");
		expect(markdown).toContain("| `/projects` | light |");
		expect(markdown).toContain("`div.flex > button.rounded-sm`");
	});

	it.each(["notApplicable", "manual", "informative"])(
		"does not count a %s audit that scores 0",
		(mode) => {
			// Arrange
			const result = lhr({
				"some-audit": { scoreDisplayMode: mode, score: 0 },
			});

			// Act
			const failures = audited(result);

			// Assert
			expect([...failures.keys()]).toEqual([]);
		},
	);

	it("stops on an audit that errored rather than counting it clean", () => {
		// Arrange
		const result = lhr({
			"color-contrast": { scoreDisplayMode: "error", score: null },
		});

		// Act
		const act = () => audited(result);

		// Assert
		expect(act).toThrow("color-contrast errored: it broke");
	});
});

describe("the tracking issue's plan", () => {
	it("leaves a labelled issue without the marker alone and opens its own", () => {
		// Arrange
		const someone: Issue = { number: 3, body: "A person's a11y note." };

		// Act
		const plan = planIssue([someone], ["color-contrast"], "report\n", run);

		// Assert
		expect(plan.action).toBe("create");
	});

	it("closes its own issue with a comment when the audit is clean", () => {
		// Arrange
		const someone: Issue = { number: 3, body: "A person's a11y note." };

		// Act
		const plan = planIssue(
			[someone, trackedIssue(["color-contrast"])],
			[],
			"",
			run,
		);

		// Assert
		expect(plan).toEqual({
			action: "close",
			number: 7,
			comment: `The accessibility audit of abc123 is clean: ${run.url}`,
		});
	});

	it("edits the body and comments with what started and stopped failing", () => {
		// Arrange
		const tracked = trackedIssue(["color-contrast", "target-size"]);

		// Act
		const plan = planIssue(
			[tracked],
			["target-size", "aria-dialog-name"],
			"report\n",
			run,
		);

		// Assert
		expect(plan).toMatchObject({
			action: "edit",
			number: 7,
			comment: `New: \`aria-dialog-name\`. Fixed: \`color-contrast\`. Run: ${run.url}`,
		});
	});

	it("edits the body without a comment when the same audits fail", () => {
		// Arrange
		const tracked = trackedIssue(["color-contrast", "target-size"]);

		// Act
		const plan = planIssue(
			[tracked],
			["target-size", "color-contrast"],
			"report\n",
			run,
		);

		// Assert
		expect(plan).toEqual({
			action: "edit",
			number: 7,
			body: expect.any(String),
		});
	});
});
