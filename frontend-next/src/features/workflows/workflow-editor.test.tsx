import { describe, expect, it } from "vitest";
import { buildDemoHandlers } from "@/test/demo/handlers";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

describe("the workflow editor", () => {
	it("draws the workflow as sentences, with the last run's statuses and passes", async () => {
		server.use(...buildDemoHandlers());
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/raise-gas",
		});

		const solve = await screen.findByRole("treeitem", {
			name: "Solve step solve",
		});
		expect(
			within(solve).getByRole("button", { name: "on infeasible" }),
		).toHaveTextContent("continue");
		expect(
			await screen.findByRole("treeitem", { name: "Change step raise" }),
		).toBeVisible();
		const scrubber = await screen.findByRole("group", { name: "Pass shown" });
		const passes = within(scrubber).getAllByRole("button");
		expect(passes).toHaveLength(5);
		expect(passes.at(-1)).toHaveAttribute("aria-pressed", "true");
	});

	it("shows a loop's passes in the dock when the loop is selected", async () => {
		server.use(...buildDemoHandlers());
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/raise-gas",
		});

		await user.click(
			await screen.findByRole("treeitem", { name: "Loop until raise-loop" }),
		);

		expect(await screen.findByText("Finished on pass 5.")).toBeVisible();
		const rows = within(screen.getByRole("table")).getAllByRole("row");
		expect(rows).toHaveLength(6);
		expect(rows.at(-1)).toHaveTextContent("held");
	});

	it("widens the dock from the keyboard, keeps the width, and resets it", async () => {
		server.use(...buildDemoHandlers());
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/raise-gas",
		});
		const dock = await screen.findByRole("complementary", { name: "Dock" });
		const handle = within(dock).getByRole("separator", {
			name: "Resize the dock",
		});

		handle.focus();
		await user.keyboard("{ArrowLeft}");

		expect(dock).toHaveStyle({ width: "280px" });
		expect(localStorage.getItem("conductor.workflow-dock-width")).toBe("280");

		await user.keyboard("{Home}");

		expect(dock.style.width).toBe("");
		expect(localStorage.getItem("conductor.workflow-dock-width")).toBeNull();
	});

	it("shows the check's refusal on the value it names", async () => {
		server.use(...buildDemoHandlers());
		const user = userEvent.setup();
		await renderWithRouter({
			initialLocation: "/projects/Demo/workflows/yearly-build",
		});

		const step = await screen.findByRole("treeitem", {
			name: "Calculate step total",
		});
		const field = within(step).getByRole("combobox", { name: "expression" });
		await user.clear(field);
		await user.type(field, "sum(Generatr.p_nom");

		expect(
			await screen.findByRole("alert", {}, { timeout: 4000 }),
		).toHaveTextContent("PyPSA has no component type `Generatr`");
		await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
		expect(screen.getByRole("button", { name: /1 problem/ })).toBeVisible();
	});
});
