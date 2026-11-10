import { expect, test } from "vitest";
import { issueLink, type PageDetails } from "./feedback-link";

const DETAILS: PageDetails = {
	version: "1.2.3",
	desktop: false,
	route: "/projects/$project",
	framework: undefined,
	window: "1440×900",
	theme: "dark",
	language: "en-GB",
	userAgent: "Mozilla/5.0",
};

test("a text too long for GitHub's link is cut, and the page details are kept", () => {
	// Act
	const link = issueLink("x".repeat(20_000), DETAILS);

	// Assert
	expect(link.length).toBeLessThanOrEqual(6000);
	const body = new URL(link).searchParams.get("body") ?? "";
	expect(body).toMatch(/^x+\n\nPage details\n/);
	expect(body).toContain("- Window: 1440×900, dark theme");
	expect(body).toContain("- Browser: Mozilla/5.0");
});
