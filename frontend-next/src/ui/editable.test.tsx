import axe from "axe-core";
import { useState } from "react";
import { expect, test } from "vitest";
import { renderWithQuery, screen, userEvent, waitFor } from "@/test/render";
import {
	Editable,
	EditableInput,
	EditablePreview,
	EditableTextarea,
} from "@/ui/editable";

type Answer = "accept" | "refuse";

function Title({
	initial = "Aurelia",
	readOnly = false,
	multiline = false,
	answer = "accept",
	sent = [],
}: {
	initial?: string;
	readOnly?: boolean;
	multiline?: boolean;
	answer?: Answer;
	sent?: string[];
}) {
	const [value, setValue] = useState(initial);
	return (
		<Editable
			value={value}
			readOnly={readOnly}
			placeholder="No description."
			aria-label="Name"
			onSubmit={async (next) => {
				sent.push(next);
				if (answer === "refuse") throw new Error("refused");
				setValue(next);
			}}
		>
			<h1>
				<EditablePreview />
				{multiline ? <EditableTextarea /> : <EditableInput />}
			</h1>
			<button type="button">Elsewhere</button>
		</Editable>
	);
}

test("clicking the preview opens the editor on the value, and Enter saves the trimmed draft", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title sent={sent} />);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });
	expect(input).toHaveValue("Aurelia");
	expect(input).toHaveFocus();
	await userEvent.clear(input);
	await userEvent.type(input, "  Aurelia v2 {Enter}");

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Aurelia v2" }),
	).toBeVisible();
	expect(sent).toEqual(["Aurelia v2"]);
});

test("Enter on the focused preview opens the editor", async () => {
	// Arrange
	renderWithQuery(<Title />);
	await userEvent.tab();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
});

test("blurring the editor saves it", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(
		<>
			<Title sent={sent} />
			<button type="button">Outside</button>
		</>,
	);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "!");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Outside" }));

	// Assert
	expect(sent).toEqual(["Aurelia!"]);
});

test("moving focus within the Editable keeps the editor open and saves nothing", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "!");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Elsewhere" }));

	// Assert
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Aurelia!");
	expect(sent).toEqual([]);
});

test("Escape restores the value and saves nothing", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Name" }),
		" v2{Escape}",
	);

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(screen.getByRole("heading", { name: "Aurelia" })).toBeVisible();
	expect(sent).toEqual([]);
});

test.each([
	["an unchanged", "{Enter}"],
	["a blank", "{Control>}a{/Control}{Backspace}   {Enter}"],
])("%s name saves nothing", async (_, keys) => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Act
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), keys);

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(screen.getByRole("heading", { name: "Aurelia" })).toBeVisible();
	expect(sent).toEqual([]);
});

test("a refused save reopens the editor with the draft", async () => {
	// Arrange
	renderWithQuery(<Title answer="refuse" />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Name" }),
		" v2{Enter}",
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
			"Aurelia v2",
		),
	);
});

test("in the textarea Shift+Enter starts a line and Enter saves, and a blank clears the value", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title multiline sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });

	// Act
	await userEvent.type(input, "{Shift>}{Enter}{/Shift}Second");
	expect(input).toHaveValue("Aurelia\nSecond");
	await userEvent.clear(input);
	await userEvent.type(input, "{Enter}");

	// Assert
	expect(sent).toEqual([""]);
	expect(await screen.findByText("No description.")).toBeVisible();
});

test("a read-only Editable shows its value and never opens", async () => {
	// Arrange
	renderWithQuery(<Title readOnly />);

	// Act
	await userEvent.click(screen.getByText("Aurelia"));

	// Assert
	expect(screen.queryByRole("button", { name: "Aurelia" })).toBeNull();
	expect(screen.queryByRole("textbox")).toBeNull();
});

test("passes an axe check, closed and open", async () => {
	// Arrange
	const { container } = renderWithQuery(<Title />);
	expect((await axe.run(container)).violations).toEqual([]);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});

test("a read-only Editable stays closed when asked to edit", () => {
	// Act
	renderWithQuery(
		<Editable value="Aurelia" readOnly editing onSubmit={async () => {}}>
			<EditablePreview />
			<EditableInput />
		</Editable>,
	);

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(screen.getByText("Aurelia")).toBeVisible();
});
