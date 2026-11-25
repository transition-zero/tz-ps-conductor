import { beforeEach, describe, expect, it } from "vitest";
import { useFolds } from "@/features/workflows/use-folds";
import { buildDemoHandlers } from "@/test/demo/handlers";
import { renderWithRouter, screen, userEvent, within } from "@/test/render";
import { server } from "@/test/server";

describe("a function in the editor", () => {
	beforeEach(() => {
		useFolds.setState({ folds: {} });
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
});
