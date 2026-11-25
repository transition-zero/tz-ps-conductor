import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useFolds } from "@/features/workflows/use-folds";
import { buildDemoHandlers } from "@/test/demo/handlers";
import { renderWithRouter, screen, userEvent, waitFor } from "@/test/render";
import { server } from "@/test/server";

describe("folding a frame", () => {
	beforeEach(() => {
		useFolds.setState({ folds: {} });
	});

	it("folds a loop to one line, keeps it out of the form, and opens it for a step inside", async () => {
		// Arrange
		server.use(...buildDemoHandlers());
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/raise-gas",
		});
		await screen.findByRole("treeitem", { name: "Solve step solve" });

		// Act
		await user.click(screen.getByRole("button", { name: "Fold raise-loop" }));

		// Assert
		expect(
			screen.queryByRole("treeitem", { name: "Solve step solve" }),
		).not.toBeInTheDocument();
		expect(screen.getByText("· 2 steps")).toBeVisible();
		expect(useFolds.getState().folds["Demo/raise-gas"]).toEqual(["raise-loop"]);

		// Act
		act(() => useEditorStore.setState({ selectedId: "solve" }));

		// Assert
		await waitFor(() =>
			expect(
				screen.getByRole("treeitem", { name: "Solve step solve" }),
			).toBeVisible(),
		);
	});

	it("folds every frame from the toolbar", async () => {
		// Arrange
		server.use(...buildDemoHandlers());
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/yearly-build",
		});
		await screen.findByRole("treeitem", { name: /^If / });

		// Act
		await user.click(screen.getByRole("button", { name: "Collapse all" }));

		// Assert
		expect(screen.queryByRole("treeitem", { name: /^If / })).toBeNull();
		expect(
			screen.getByRole("button", { name: "Expand all" }),
		).toBeInTheDocument();
	});
});
