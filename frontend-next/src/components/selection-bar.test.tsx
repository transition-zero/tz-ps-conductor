import axe from "axe-core";
import { expect, test, vi } from "vitest";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { renderWithQuery as render, screen, userEvent } from "@/test/render";

test("nothing is ticked, so there is no bar", () => {
	render(
		<SelectionBar count={0} onClear={() => {}}>
			<SelectionBarAction>Delete…</SelectionBarAction>
		</SelectionBar>,
	);

	expect(screen.queryByRole("toolbar")).toBeNull();
});

test("the bar counts the ticks, holds its actions and clears them", async () => {
	const onClear = vi.fn();
	const onDelete = vi.fn();
	render(
		<SelectionBar count={1234} onClear={onClear}>
			<SelectionBarAction variant="destructive" onClick={onDelete}>
				Delete…
			</SelectionBarAction>
		</SelectionBar>,
	);
	const bar = screen.getByRole("toolbar", { name: "Selected" });

	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	await userEvent.click(
		screen.getByRole("button", { name: "Clear selection" }),
	);

	expect(bar).toHaveTextContent("1,234 selected");
	expect(onDelete).toHaveBeenCalledOnce();
	expect(onClear).toHaveBeenCalledOnce();
});

test("passes an axe check", async () => {
	const { container } = render(
		<SelectionBar count={2} onClear={() => {}}>
			<SelectionBarAction>Delete…</SelectionBarAction>
		</SelectionBar>,
	);

	const { violations } = await axe.run(container);

	expect(violations).toEqual([]);
});
