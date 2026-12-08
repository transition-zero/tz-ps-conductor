import axe from "axe-core";
import { expect, test, vi } from "vitest";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { renderWithQuery as render, screen, userEvent } from "@/test/render";

test("nothing is ticked, so there is no bar", () => {
	// Act
	render(
		<SelectionBar count={0} onClear={() => {}}>
			<SelectionBarAction>Delete…</SelectionBarAction>
		</SelectionBar>,
	);

	// Assert
	expect(screen.queryByRole("toolbar")).toBeNull();
});

test("the bar counts the ticks, holds its actions and clears them", async () => {
	// Arrange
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

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Delete…" }));
	await userEvent.click(
		screen.getByRole("button", { name: "Clear selection" }),
	);

	// Assert
	expect(bar).toHaveTextContent("1,234 selected");
	expect(onDelete).toHaveBeenCalledOnce();
	expect(onClear).toHaveBeenCalledOnce();
});

test("a bar given no style is held within the viewport", () => {
	// Act
	render(
		<SelectionBar count={2} onClear={() => {}}>
			<SelectionBarAction>Delete…</SelectionBarAction>
		</SelectionBar>,
	);

	// Assert
	expect(
		screen.getByRole("toolbar", { name: "Selected" }).style.maxWidth,
	).toMatch(/^calc\((100vw - 2rem|-2rem \+ 100vw)\)$/);
});

test("passes an axe check", async () => {
	// Arrange
	const { container } = render(
		<SelectionBar count={2} onClear={() => {}}>
			<SelectionBarAction>Delete…</SelectionBarAction>
		</SelectionBar>,
	);

	// Act
	const { violations } = await axe.run(container);

	// Assert
	expect(violations).toEqual([]);
});
