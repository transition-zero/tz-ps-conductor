import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent, waitFor } from "#/test/render";
import { EditableText } from "./editable-text";

test("Enter commits the edited text", async () => {
	// Arrange
	const commit = vi.fn().mockResolvedValue(undefined);
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.clear(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard("New{Enter}");

	// Assert
	expect(commit).toHaveBeenCalledExactlyOnceWith("New");
});

test("blur commits the edited text", async () => {
	// Arrange
	const commit = vi.fn().mockResolvedValue(undefined);
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.type(
		screen.getByRole("textbox", { name: "Description" }),
		"er",
	);
	await userEvent.click(document.body);

	// Assert
	expect(commit).toHaveBeenCalledExactlyOnceWith("Older");
});

test("Escape cancels without committing", async () => {
	// Arrange
	const commit = vi.fn().mockResolvedValue(undefined);
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.keyboard("er{Escape}");

	// Assert
	expect(commit).not.toHaveBeenCalled();
	expect(
		screen.getByRole("button", { name: "Edit description: Old" }),
	).toBeInTheDocument();
});

test("Cancel discards the edited text without committing", async () => {
	// Arrange
	const commit = vi.fn().mockResolvedValue(undefined);
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.keyboard("er");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(commit).not.toHaveBeenCalled();
	expect(
		screen.getByRole("button", { name: "Edit description: Old" }),
	).toBeInTheDocument();
});

test("Cancel reached with Tab discards the edited text", async () => {
	// Arrange
	const commit = vi.fn().mockResolvedValue(undefined);
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.keyboard("er");

	// Act
	await userEvent.tab();
	await userEvent.tab();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(commit).not.toHaveBeenCalled();
	expect(
		screen.getByRole("button", { name: "Edit description: Old" }),
	).toBeInTheDocument();
});

test("Save commits the edited text once", async () => {
	// Arrange
	const commit = vi.fn().mockResolvedValue(undefined);
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.keyboard("er");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Save" }));

	// Assert
	expect(commit).toHaveBeenCalledExactlyOnceWith("Older");
	expect(
		screen.queryByRole("textbox", { name: "Description" }),
	).not.toBeInTheDocument();
});

test("a rejected commit shows the old text again", async () => {
	// Arrange
	const commit = vi.fn().mockRejectedValue(new Error("refused"));
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.keyboard("er{Enter}");

	// Assert
	expect(
		await screen.findByRole("button", { name: "Edit description: Old" }),
	).toBeInTheDocument();
	expect(screen.queryByText("Older")).not.toBeInTheDocument();
});

test("an empty value shows the placeholder", () => {
	// Arrange
	const commit = vi.fn();

	// Act
	renderWithQuery(
		<EditableText
			value=""
			label="Description"
			placeholder="No description"
			commit={commit}
		/>,
	);

	// Assert
	expect(
		screen.getByRole("button", { name: "Edit description: No description" }),
	).toHaveTextContent("No description");
});

test("a second edit waits for the pending save", async () => {
	// Arrange
	let settle: () => void = () => {};
	const commit = vi.fn(
		() =>
			new Promise<void>((resolve) => {
				settle = resolve;
			}),
	);
	renderWithQuery(
		<EditableText value="Old" label="Description" commit={commit} />,
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.keyboard("er{Enter}");

	// Act
	const trigger = screen.getByRole("button", {
		name: "Edit description: Older",
	});
	await userEvent.click(trigger);

	// Assert
	expect(trigger).toBeDisabled();
	expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
	settle();
	await waitFor(() => expect(trigger).toBeEnabled());
	expect(commit).toHaveBeenCalledTimes(1);
});

test("opening an edit calls onStart once", async () => {
	// Arrange
	const onStart = vi.fn();
	renderWithQuery(
		<EditableText
			value="Old"
			label="Description"
			commit={vi.fn().mockResolvedValue(undefined)}
			onStart={onStart}
		/>,
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description: Old" }),
	);
	await userEvent.keyboard("er");

	// Assert
	expect(onStart).toHaveBeenCalledOnce();
});
