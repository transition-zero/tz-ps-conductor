import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFolds } from "@/features/workflows/use-folds";
import { buildDemoHandlers } from "@/test/demo/handlers";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";

describe("a function in the editor", () => {
	beforeEach(() => {
		vi.stubEnv("VITE_WORKFLOW_DEMO", "true");
		useFolds.setState({ folds: {} });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("opens a call in place, shared by every use, and offers the function as a step", async () => {
		// Arrange
		server.use(...buildDemoHandlers());
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/top-up-gas",
		});
		const call = await screen.findByRole("treeitem", {
			name: "add-gas step head-start",
		});

		// Act
		await user.click(
			within(call).getByRole("button", { name: "Open add-gas" }),
		);

		// Assert
		expect(
			await screen.findByText(
				"Used in 2 places. A change here changes each of them.",
			),
		).toBeVisible();
		expect(
			screen.getByRole("treeitem", { name: "Change step add-gas-change" }),
		).toBeVisible();

		// Act
		await user.click(
			screen.getAllByRole("button", { name: /^Add a step$/ }).at(-1) ?? call,
		);
		await user.click(
			await screen.findByRole("button", { name: "Show every step" }),
		);

		// Assert
		expect(
			await screen.findByRole("option", { name: /add-gas/ }),
		).toBeInTheDocument();
		expect(screen.getByText("This workflow")).toBeInTheDocument();
	});

	it("is not offered against a real server", async () => {
		// Arrange
		vi.stubEnv("VITE_WORKFLOW_DEMO", "");
		server.use(...buildDemoHandlers());
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/raise-gas",
		});
		const node = await screen.findByRole("treeitem", {
			name: "Solve step solve",
		});

		// Act
		await user.hover(node);
		await user.click(screen.getByRole("button", { name: "More for solve" }));

		// Assert
		expect(
			screen.queryByRole("menuitem", { name: "Make a function" }),
		).toBeNull();
	});
});
