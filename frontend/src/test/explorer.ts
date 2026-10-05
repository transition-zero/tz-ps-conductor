import { http } from "msw";
import { problemResponse } from "./problem";
import { screen, within } from "./render";
import { server } from "./server";

export function tree() {
	return within(screen.getByRole("navigation", { name: "Projects" }));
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
