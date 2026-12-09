import { expect, test, vi } from "vitest";
import { CardFrame } from "@/features/visualisation/card-frame";
import { renderWithQuery as render, screen, userEvent } from "@/test/render";

let broken = true;

function Chart() {
	if (broken) throw new TypeError("Cannot read properties of undefined");
	return <p>Chart drawn</p>;
}

test("a card that throws keeps its title, grip and menu, and offers Try again and Customise", async () => {
	// Arrange
	broken = true;
	const onEdit = vi.fn();
	render(
		<CardFrame
			cols={6}
			fits={new Map()}
			id="card"
			broken={{
				title: "Generation by carrier",
				handle: <button type="button">Move</button>,
				menu: <button type="button">Card menu</button>,
				onEdit,
			}}
		>
			{() => <Chart />}
		</CardFrame>,
	);
	const alert = screen.getByRole("alert");

	// Assert
	expect(alert).toHaveTextContent("This card could not be drawn");
	expect(alert).toHaveTextContent("Cannot read properties of undefined");
	expect(
		screen.getByRole("heading", { name: "Generation by carrier" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Move" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Card menu" })).toBeVisible();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Customise" }));

	// Assert
	expect(onEdit).toHaveBeenCalledOnce();

	// Act
	broken = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(screen.getByText("Chart drawn")).toBeVisible();
});

test("a card with no editor offers only Try again", () => {
	// Arrange
	broken = true;

	// Act
	render(
		<CardFrame
			cols={6}
			fits={new Map()}
			id="card"
			broken={{ title: "Buses", handle: null, menu: null }}
		>
			{() => <Chart />}
		</CardFrame>,
	);

	// Assert
	expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Customise" })).toBeNull();
});

test("a throw while the card is built is caught by its frame too", () => {
	// Act
	render(
		<CardFrame
			cols={6}
			fits={new Map()}
			id="card"
			broken={{ title: "Buses", handle: null, menu: null }}
		>
			{() => {
				throw new TypeError("No settings");
			}}
		</CardFrame>,
	);

	// Assert
	expect(screen.getByRole("alert")).toHaveTextContent("No settings");
});
