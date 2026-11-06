import { expect, test } from "vitest";
import { getGetCapabilitiesMockHandler } from "@/sdk/generated/capabilities/capabilities.msw";
import { renderWithRouter, screen } from "@/test/render";
import { server } from "@/test/server";

test("the index shows the server's capabilities", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: {
				is_available: true,
				reason: "configured",
				detail: "Every version of a network is kept.",
			},
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "Switch to a storage that keeps measures.",
			},
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(screen.getByRole("heading", { name: "Composer" })).toBeInTheDocument();
	expect(await screen.findByText("network_history")).toBeInTheDocument();
	expect(
		screen.getByText("Every version of a network is kept."),
	).toBeInTheDocument();
	expect(screen.getByText("run_measures")).toBeInTheDocument();
	expect(
		screen.getByText("Switch to a storage that keeps measures."),
	).toBeInTheDocument();
});
