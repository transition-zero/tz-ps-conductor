import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent } from "#/test/render";
import { Pager } from "./pager";

function pager() {
	return screen.getByRole("navigation", { name: "Pages of runs" });
}

test("Previous is disabled on the first page, and Next is not", () => {
	// Arrange
	renderWithQuery(
		<Pager label="Pages of runs" page={1} pages={3} onPage={() => {}} />,
	);

	// Act
	const previous = screen.getByRole("button", { name: "Previous" });

	// Assert
	expect(previous).toBeDisabled();
	expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
});

test("Next is disabled on the last page, and Previous is not", () => {
	// Arrange
	renderWithQuery(
		<Pager label="Pages of runs" page={3} pages={3} onPage={() => {}} />,
	);

	// Act
	const next = screen.getByRole("button", { name: "Next" });

	// Assert
	expect(next).toBeDisabled();
	expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();
});

test("Next is disabled while the count of pages is unknown", () => {
	// Arrange
	renderWithQuery(
		<Pager
			label="Pages of runs"
			page={2}
			pages={undefined}
			onPage={() => {}}
		/>,
	);

	// Act
	const next = screen.getByRole("button", { name: "Next" });

	// Assert
	expect(next).toBeDisabled();
	expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();
});

test("Next asks for the page after", async () => {
	// Arrange
	const onPage = vi.fn();
	renderWithQuery(
		<Pager label="Pages of runs" page={2} pages={3} onPage={onPage} />,
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Next" }));

	// Assert
	expect(onPage).toHaveBeenCalledExactlyOnceWith(3);
});

test("Previous asks for the page before", async () => {
	// Arrange
	const onPage = vi.fn();
	renderWithQuery(
		<Pager label="Pages of runs" page={2} pages={3} onPage={onPage} />,
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Previous" }));

	// Assert
	expect(onPage).toHaveBeenCalledExactlyOnceWith(1);
});

test("a step names Previous and Next by what one click moves over", () => {
	// Arrange
	renderWithQuery(
		<Pager
			label="Pages of runs"
			page={2}
			pages={3}
			step="8 runs"
			onPage={() => {}}
		/>,
	);

	// Act
	const buttons = screen.getAllByRole("button");

	// Assert
	expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
		"Previous 8 runs",
		"Next 8 runs",
	]);
});

test("the pager shows its summary first, and its position between Previous and Next", () => {
	// Arrange
	renderWithQuery(
		<Pager
			label="Pages of runs"
			page={2}
			pages={3}
			summary="9 to 16 of 20"
			position="Page 2 of 3"
			onPage={() => {}}
		/>,
	);

	// Act
	const shown = pager().textContent;

	// Assert
	expect(shown).toBe("9 to 16 of 20PreviousPage 2 of 3Next");
});
