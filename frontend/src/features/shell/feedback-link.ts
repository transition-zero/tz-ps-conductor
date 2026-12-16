const REPO_URL = "https://github.com/transition-zero/tz-ps-conductor";

export type Rating = "up" | "down";

export interface PageDetails {
	version: string | undefined;
	desktop: boolean;
	route: string;
	framework: string | undefined;
	window: string;
	theme: "light" | "dark";
	language: string;
	userAgent: string;
}

function detailsText(details: PageDetails): string {
	const lines = [
		`- App version: ${details.version ?? "unknown"}`,
		`- ${details.desktop ? "Desktop app" : "Web app"}`,
		`- Page: ${details.route}`,
		...(details.framework === undefined
			? []
			: [`- Framework: ${details.framework}`]),
		`- Window: ${details.window}, ${details.theme} theme`,
		`- Language: ${details.language}`,
		`- Browser: ${details.userAgent}`,
	];
	return `Page details\n${lines.join("\n")}`;
}

function newLink(
	kind: "issues" | "discussions",
	params: Record<string, string>,
	text: string,
	details: PageDetails | undefined,
): string {
	const body = [text.trim(), details && detailsText(details)]
		.filter(Boolean)
		.join("\n\n");
	return `${REPO_URL}/${kind}/new?${new URLSearchParams({ ...params, body })}`;
}

function firstLine(text: string): string {
	return text.trim().split("\n")[0] ?? "";
}

export function issueLink(text: string, details: PageDetails | undefined) {
	return newLink(
		"issues",
		{ title: firstLine(text), labels: "type:bug" },
		text,
		details,
	);
}

export function ideaLink(text: string, details: PageDetails | undefined) {
	return newLink(
		"discussions",
		{ category: "ideas", title: firstLine(text) },
		text,
		details,
	);
}

export function discussionLink(
	{ rating, comment }: { rating: Rating | null; comment: string },
	details: PageDetails | undefined,
) {
	const thumb = rating === null ? "" : rating === "up" ? "👍 " : "👎 ";
	return newLink(
		"discussions",
		{ category: "feedback", title: `${thumb}${firstLine(comment)}` },
		comment,
		details,
	);
}
