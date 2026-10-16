import type { Result } from "lighthouse";

export const PROJECT = "demo";
export const NETWORK = "example3";
export const HOVER_PATH = `/projects/${PROJECT}/networks/${NETWORK}`;
export const HOVER_LABEL = `${HOVER_PATH} (rail row hovered)`;
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export interface Failure {
	title: string;
	pages: Map<string, Theme[]>;
	selectors: Set<string>;
}

// Static segments beat parameters, so `/versions/compare` is not taken for a `$type`.
export function routeShape(
	patterns: string[][],
	path: string,
): string | undefined {
	const segments = path.split("/").filter(Boolean);
	const matches = patterns.filter(
		(pattern) =>
			pattern.length === segments.length &&
			pattern.every((part, i) => part.startsWith("$") || part === segments[i]),
	);
	const params = (pattern: string[]) =>
		pattern.filter((part) => part.startsWith("$")).length;
	matches.sort((a, b) => params(a) - params(b));
	return matches[0] && `/${matches[0].join("/")}`;
}

export function shortSelector(selector: string): string {
	const tail = selector
		.split(" > ")
		.slice(-2)
		.join(" > ")
		.replace(/#base-ui-[\w-]+/g, "");
	return tail.length > 80 ? `${tail.slice(0, 77)}...` : tail;
}

export function collect(
	failures: Map<string, Failure>,
	lhr: Result,
	path: string,
	theme: Theme,
) {
	for (const ref of lhr.categories.accessibility?.auditRefs ?? []) {
		const result = lhr.audits[ref.id];
		if (result?.scoreDisplayMode === "error") {
			throw new Error(
				`${path} (${theme}): ${ref.id} errored: ${result.errorMessage ?? "no message"}`,
			);
		}
		if (result?.scoreDisplayMode !== "binary" || result.score !== 0) continue;
		const failure = failures.get(ref.id) ?? {
			title: result.title,
			pages: new Map(),
			selectors: new Set(),
		};
		failure.pages.set(path, [...(failure.pages.get(path) ?? []), theme]);
		const items = (
			result.details as { items?: { node?: { selector?: string } }[] }
		)?.items;
		for (const item of items ?? []) {
			if (item.node?.selector)
				failure.selectors.add(shortSelector(item.node.selector));
		}
		failures.set(ref.id, failure);
	}
}

const MAX_ROWS = 25;
const MAX_SELECTORS = 6;

export function report(
	pages: string[],
	failures: Map<string, Failure>,
): string {
	const failing = new Set(
		[...failures.values()].flatMap((f) => [...f.pages.keys()]),
	);
	const lines = [
		`Lighthouse audited ${pages.length - 1} pages found from \`/projects\` and \`/frameworks\`, and \`${HOVER_PATH}\` with a rail row hovered, each in the light and dark themes, against project \`${PROJECT}\` with network \`${NETWORK}\`.`,
		"",
		failures.size === 0
			? "**No accessibility audit fails.**"
			: `**${failures.size} audits fail, on ${failing.size} of the ${pages.length} audited.**`,
	];
	for (const [id, failure] of [...failures].sort(([a], [b]) =>
		a.localeCompare(b),
	)) {
		const rows = [...failure.pages].sort(([a], [b]) => a.localeCompare(b));
		lines.push(
			"",
			`### \`${id}\``,
			"",
			failure.title,
			"",
			"| Page | Themes |",
			"| --- | --- |",
		);
		for (const [path, themes] of rows.slice(0, MAX_ROWS)) {
			lines.push(`| \`${path}\` | ${themes.join(", ")} |`);
		}
		if (rows.length > MAX_ROWS)
			lines.push(`| and ${rows.length - MAX_ROWS} more | |`);
		const selectors = [...failure.selectors];
		if (selectors.length > 0) {
			const shown = selectors
				.slice(0, MAX_SELECTORS)
				.map((s) => `\`${s.replaceAll("|", "\\|")}\``);
			const more =
				selectors.length > MAX_SELECTORS
					? `, and ${selectors.length - MAX_SELECTORS} more`
					: "";
			lines.push("", `Selectors: ${shown.join(", ")}${more}.`);
		}
	}
	lines.push("", "<details><summary>Pages audited</summary>", "");
	for (const path of pages) lines.push(`- \`${path}\``);
	lines.push("", "</details>");
	return `${lines.join("\n")}\n`;
}

export interface Issue {
	number: number;
	body: string;
}

export interface Run {
	sha: string;
	url: string;
}

export type IssuePlan =
	| { action: "none" }
	| { action: "create"; body: string }
	| { action: "edit"; number: number; body: string; comment?: string }
	| { action: "close"; number: number; comment: string };

// The marker is how the workflow knows its own issue: a person's issue under the same
// label never carries it, so it is never edited or closed.
const MARKER = /<!-- a11y-audit:tracking failing=([\w,-]*) -->/;

function marker(failing: string[]): string {
	return `<!-- a11y-audit:tracking failing=${failing.join(",")} -->`;
}

const codes = (ids: string[]) => ids.map((id) => `\`${id}\``).join(", ");

export function planIssue(
	open: Issue[],
	failing: string[],
	markdown: string,
	run: Run,
): IssuePlan {
	const tracked = open.find((issue) => MARKER.test(issue.body));
	if (failing.length === 0) {
		return tracked
			? {
					action: "close",
					number: tracked.number,
					comment: `The accessibility audit of ${run.sha} is clean: ${run.url}`,
				}
			: { action: "none" };
	}

	const now = [...failing].sort();
	const body = [
		`The nightly accessibility audit of ${run.sha} fails: ${run.url}`,
		"",
		"The run's `a11y-report` artifact holds each page's Lighthouse report.",
		"",
		markdown,
		marker(now),
		"",
	].join("\n");
	if (!tracked) return { action: "create", body };

	const before = (MARKER.exec(tracked.body)?.[1] ?? "")
		.split(",")
		.filter(Boolean);
	const started = now.filter((id) => !before.includes(id));
	const stopped = before.filter((id) => !now.includes(id));
	if (started.length === 0 && stopped.length === 0) {
		return { action: "edit", number: tracked.number, body };
	}
	const changes = [
		started.length > 0 && `New: ${codes(started)}.`,
		stopped.length > 0 && `Fixed: ${codes(stopped)}.`,
	].filter(Boolean);
	return {
		action: "edit",
		number: tracked.number,
		body,
		comment: `${changes.join(" ")} Run: ${run.url}`,
	};
}
