import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Issue, planIssue } from "./a11y-findings.ts";

const [issuesFile, reportDir, planDir] = process.argv.slice(2);
if (!issuesFile || !reportDir || !planDir) {
	throw new Error("Usage: a11y-issue.ts <issues.json> <report dir> <plan dir>");
}
const sha = process.env.GITHUB_SHA;
const url = process.env.RUN_URL;
if (!sha || !url) throw new Error("GITHUB_SHA and RUN_URL must be set");

const plan = planIssue(
	JSON.parse(readFileSync(issuesFile, "utf8")) as Issue[],
	JSON.parse(readFileSync(join(reportDir, "failing.json"), "utf8")) as string[],
	readFileSync(join(reportDir, "report.md"), "utf8"),
	{ sha, url },
);
mkdirSync(planDir, { recursive: true });
writeFileSync(join(planDir, "action"), plan.action);
if ("number" in plan)
	writeFileSync(join(planDir, "number"), String(plan.number));
if ("body" in plan) writeFileSync(join(planDir, "body.md"), plan.body);
if ("comment" in plan && plan.comment) {
	writeFileSync(join(planDir, "comment.md"), plan.comment);
}
