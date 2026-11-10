export const REPO_URL = "https://github.com/transition-zero/tz-ps-composer";

// GitHub accepts a prefilled link of a few thousand characters; this leaves room.
const MAX_URL_LENGTH = 6000;
const MAX_TITLE_LENGTH = 120;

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

export function detailsText(details: PageDetails): string {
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
	const tail = details === undefined ? "" : detailsText(details);
	const join = (shown: string) =>
		shown === "" || tail === "" ? shown + tail : `${shown}\n\n${tail}`;
	const link = (shown: string) => {
		const query = new URLSearchParams({ ...params, body: join(shown) });
		return `${REPO_URL}/${kind}/new?${query}`;
	};

	// Only the user's text is cut: the details are short and fixed.
	const kept = [...text];
	while (kept.length > 0 && link(kept.join("")).length > MAX_URL_LENGTH) {
		kept.length = Math.floor(kept.length * 0.9);
	}
	return link(kept.join(""));
}

function firstLine(text: string): string {
	return (text.trim().split("\n")[0] ?? "").trim().slice(0, MAX_TITLE_LENGTH);
}

export function issueLink(
	text: string,
	details: PageDetails | undefined,
): string {
	return newLink(
		"issues",
		{ title: firstLine(text), labels: "type:bug" },
		text.trim(),
		details,
	);
}

export function ideaLink(
	text: string,
	details: PageDetails | undefined,
): string {
	return newLink(
		"discussions",
		{ category: "ideas", title: firstLine(text) },
		text.trim(),
		details,
	);
}

export function discussionLink(
	form: { rating: Rating | null; comment: string },
	details: PageDetails | undefined,
): string {
	const thumb =
		form.rating === null ? "" : form.rating === "up" ? "👍 " : "👎 ";
	return newLink(
		"discussions",
		{ category: "feedback", title: `${thumb}${firstLine(form.comment)}` },
		form.comment.trim(),
		details,
	);
}
