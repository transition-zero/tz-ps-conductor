import { http } from "msw";
import { problemResponse } from "./problem";
import { screen, within } from "./render";
import { server } from "./server";

export function tree() {
	return within(screen.getByRole("navigation", { name: "Projects" }));
}

// Matches a rail count's own span, not the slot around it, which holds the actions
// button too and so has the same text.
export function countText(text: string) {
	return (_: string, element: Element | null) =>
		element?.textContent === text &&
		element.firstChild?.nodeType === Node.TEXT_NODE;
}

export function failTheListing() {
	server.use(
		http.get("*/projects", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
}
