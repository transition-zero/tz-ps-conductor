import axe from "axe-core";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import {
	act,
	fireEvent,
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
} from "@/test/render";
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
			<p>Names are unique within a project.</p>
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

test("tabbing to a control inside the Editable saves nothing, and moving on out of it saves the draft", async () => {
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
	await userEvent.tab();
	expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
	const inside = [...sent];
	const open = screen.queryByRole("textbox", { name: "Name" });
	await userEvent.click(screen.getByRole("button", { name: "Outside" }));

	// Assert
	expect(inside).toEqual([]);
	expect(open).toHaveValue("Aurelia!");
	expect(sent).toEqual(["Aurelia!"]);
});

test("a press inside the Editable that takes no focus does not save the draft", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });
	await userEvent.type(input, "!");

	// Act
	fireEvent.pointerDown(screen.getByRole("button", { name: "Elsewhere" }));
	act(() => input.blur());
	fireEvent.pointerUp(window);

	// Assert
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Aurelia!");
	expect(sent).toEqual([]);
});

test("a press on text inside the Editable hands focus back to the editor, so leaving later saves once", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(
		<>
			<Title sent={sent} />
			<button type="button">Outside</button>
		</>,
	);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });
	await userEvent.type(input, "!");

	// Act
	fireEvent.pointerDown(screen.getByText("Names are unique within a project."));
	act(() => input.blur());
	fireEvent.pointerUp(window);

	// Assert
	expect(input).toHaveFocus();
	await userEvent.click(screen.getByRole("button", { name: "Outside" }));
	expect(sent).toEqual(["Aurelia!"]);
});

test("a cancelled press inside the Editable also hands focus back to the editor", async () => {
	// Arrange
	renderWithQuery(<Title />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });

	// Act
	fireEvent.pointerDown(screen.getByText("Names are unique within a project."));
	act(() => input.blur());
	fireEvent.pointerCancel(window);

	// Assert
	expect(input).toHaveFocus();
});

test("Enter while an IME composes, as Safari reports it, saves nothing", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });
	await userEvent.type(input, "!");

	// Act
	fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });

	// Assert
	expect(input).toBeInTheDocument();
	expect(sent).toEqual([]);
});

test("the preview is named by its value and described by its action", () => {
	// Act
	renderWithQuery(<Title />);

	// Assert
	expect(
		screen.getByRole("button", { name: "Aurelia" }),
	).toHaveAccessibleDescription("Edit Name");
	expect(screen.getByRole("heading", { name: "Aurelia" })).toBeVisible();
});

function Twin({
	label,
	answer,
}: {
	label: string;
	answer: ReturnType<typeof deferred>;
}) {
	return (
		<Editable value={label} aria-label={label} onSubmit={() => answer.promise}>
			<EditablePreview />
			<EditableInput />
		</Editable>
	);
}

test("a refused save reopens with its draft but does not take focus from where the person went", async () => {
	// Arrange
	const first = deferred();
	const second = deferred();
	renderWithQuery(
		<>
			<Twin label="Aurelia" answer={first} />
			<Twin label="Borealis" answer={second} />
		</>,
	);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Aurelia" }),
		" v2{Enter}",
	);
	await userEvent.click(screen.getByRole("button", { name: "Borealis" }));
	const other = screen.getByRole("textbox", { name: "Borealis" });
	await userEvent.type(other, " v3");

	// Act
	await act(async () => first.settle(false));

	// Assert
	expect(screen.getByRole("textbox", { name: "Aurelia" })).toHaveValue(
		"Aurelia v2",
	);
	expect(other).toHaveFocus();
	expect(other).toHaveValue("Borealis v3");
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
		<Editable
			value="Aurelia"
			aria-label="Name"
			readOnly
			editing
			onSubmit={async () => {}}
		>
			<EditablePreview />
			<EditableInput />
		</Editable>,
	);

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(screen.getByText("Aurelia")).toBeVisible();
});

function deferred() {
	let settle = (_: boolean) => {};
	const promise = new Promise<void>((resolve, reject) => {
		settle = (ok) => (ok ? resolve() : reject(new Error("refused")));
	});
	return { promise, settle };
}

function Pending({
	answers,
	sent,
	editing,
	onEditingChange,
}: {
	answers: ReturnType<typeof deferred>[];
	sent: string[];
	editing?: boolean;
	onEditingChange?: (editing: boolean) => void;
}) {
	const [value, setValue] = useState("Aurelia");
	return (
		<Editable
			value={value}
			aria-label="Name"
			editing={editing}
			onEditingChange={onEditingChange}
			onSubmit={async (next) => {
				sent.push(next);
				await answers[sent.length - 1]?.promise;
				setValue(next);
			}}
		>
			<EditablePreview />
			<EditableInput />
		</Editable>
	);
}

function ControlledPending({
	answer,
	sent,
}: {
	answer: ReturnType<typeof deferred>;
	sent: string[];
}) {
	const [editing, setEditing] = useState(false);
	return (
		<>
			<Pending
				answers={[answer]}
				sent={sent}
				editing={editing}
				onEditingChange={setEditing}
			/>
			<button type="button" onClick={() => setEditing(true)}>
				Rename
			</button>
		</>
	);
}

function Controlled({
	changes = [],
	onSubmit = async () => {},
}: {
	changes?: boolean[];
	onSubmit?: (next: string) => unknown;
}) {
	const [editing, setEditing] = useState(false);
	return (
		<>
			<Editable
				value="Aurelia"
				aria-label="Name"
				editing={editing}
				onEditingChange={(next) => {
					changes.push(next);
					setEditing(next);
				}}
				onSubmit={onSubmit}
			>
				<EditablePreview />
				<EditableInput />
			</Editable>
			<button type="button" onClick={() => setEditing(true)}>
				Rename
			</button>
			<button type="button" onClick={() => setEditing(false)}>
				Close
			</button>
		</>
	);
}

test("closing a controlled editor from outside drops its draft", async () => {
	// Arrange
	renderWithQuery(<Controlled />);
	fireEvent.click(screen.getByRole("button", { name: "Rename" }));
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), " v2");

	// Act
	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	fireEvent.click(screen.getByRole("button", { name: "Rename" }));

	// Assert
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Aurelia");
});

test("a save refused by a synchronous throw, closed and reopened from outside, takes focus again", async () => {
	// Arrange
	renderWithQuery(
		<Controlled
			onSubmit={() => {
				throw new Error("refused");
			}}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Rename" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Name" }),
		" v2{Enter}",
	);
	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	const rename = screen.getByRole("button", { name: "Rename" });
	act(() => rename.focus());

	// Act
	fireEvent.click(rename);

	// Assert
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
});

function Mover({
	onSubmit,
	onCancel,
	sent,
}: {
	onSubmit?: () => void;
	onCancel?: () => void;
	sent: string[];
}) {
	const [value, setValue] = useState("Aurelia");
	return (
		<>
			<Editable
				value={value}
				aria-label="Name"
				onCancel={onCancel}
				onSubmit={(next) => {
					sent.push(next);
					onSubmit?.();
					setValue(next);
				}}
			>
				<EditablePreview />
				<EditableInput />
			</Editable>
			<button type="button">Outside</button>
		</>
	);
}

test.each([
	["onSubmit", " v2{Enter}", ["Aurelia v2"]],
	["onCancel", " v2{Escape}", []],
])(
	"when %s moves focus away nothing more is saved",
	async (which, keys, expected) => {
		// Arrange
		const sent: string[] = [];
		const away = () => screen.getByRole("button", { name: "Outside" }).focus();
		renderWithQuery(
			<Mover
				sent={sent}
				onSubmit={which === "onSubmit" ? away : undefined}
				onCancel={which === "onCancel" ? away : undefined}
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

		// Act
		await userEvent.type(screen.getByRole("textbox", { name: "Name" }), keys);

		// Assert
		expect(sent).toEqual(expected);
	},
);

test("leaving the window saves nothing", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Title sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });
	await userEvent.type(input, "!");
	const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);

	// Act
	act(() => input.blur());

	// Assert
	hasFocus.mockRestore();
	expect(sent).toEqual([]);
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Aurelia!");
});

test("a press inside that ends with focus on something outside leaves focus there", async () => {
	// Arrange
	renderWithQuery(
		<>
			<Title />
			<button type="button">Outside</button>
		</>,
	);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const outside = screen.getByRole("button", { name: "Outside" });

	// Act
	fireEvent.pointerDown(screen.getByText("Names are unique within a project."));
	act(() => outside.focus());
	fireEvent.pointerUp(window);

	// Assert
	expect(outside).toHaveFocus();
});

test("a press inside that ends with focus on something outside saves the draft once", async () => {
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
	const outside = screen.getByRole("button", { name: "Outside" });

	// Act
	fireEvent.pointerDown(screen.getByText("Names are unique within a project."));
	act(() => outside.focus());
	fireEvent.pointerUp(window);

	// Assert
	expect(sent).toEqual(["Aurelia!"]);
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Aurelia!" })).toBeVisible(),
	);
	expect(outside).toHaveFocus();
});

test("after a save refused by a synchronous throw, leaving the editor saves the corrected draft", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(
		<>
			<Editable
				value="Aurelia"
				aria-label="Name"
				onSubmit={(next) => {
					sent.push(next);
					throw new Error("refused");
				}}
			>
				<EditablePreview />
				<EditableInput />
			</Editable>
			<button type="button">Outside</button>
		</>,
	);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	const input = screen.getByRole("textbox", { name: "Name" });
	await userEvent.type(input, " v2{Enter}");
	await userEvent.type(input, "!");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Outside" }));

	// Assert
	expect(sent).toEqual(["Aurelia v2", "Aurelia v2!"]);
});

test("a multi-line preview keeps its line breaks", async () => {
	// Arrange
	renderWithQuery(<Title multiline />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Name" }),
		"{Shift>}{Enter}{/Shift}Second{Enter}",
	);

	// Assert
	const preview = await screen.findByRole("button", {
		name: /Aurelia\s+Second/,
	});
	expect(preview.textContent).toContain("Aurelia\nSecond");
});

test("an empty preview with no placeholder is named by its action", async () => {
	// Arrange
	const { container } = renderWithQuery(
		<Editable value="" aria-label="Name" onSubmit={() => {}}>
			<EditablePreview />
			<EditableInput />
		</Editable>,
	);

	// Assert
	expect(screen.getByRole("button", { name: "Edit Name" })).toBeVisible();
	expect((await axe.run(container)).violations).toEqual([]);
});

test("while a save is pending the preview shows the new value, and a click does not reopen it", async () => {
	// Arrange
	const answer = deferred();
	const sent: string[] = [];
	renderWithQuery(<Pending answers={[answer]} sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Name" }),
		" v2{Enter}",
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Aurelia v2" }));

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	await act(async () => answer.settle(true));
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(sent).toEqual(["Aurelia v2"]);
});

test("a controlled editor asked to open while a save is pending waits, and sends no second save", async () => {
	// Arrange
	const answer = deferred();
	const sent: string[] = [];
	renderWithQuery(<ControlledPending answer={answer} sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Name" }),
		" v2{Enter}",
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Rename" }));
	const whilePending = screen.queryByRole("textbox");
	await act(async () => answer.settle(true));

	// Assert
	expect(whilePending).toBeNull();
	expect(sent).toEqual(["Aurelia v2"]);
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
		"Aurelia v2",
	);
});

test("a controlled Editable opens and closes with its editing prop, and reports each change", async () => {
	// Arrange
	const changes: boolean[] = [];
	renderWithQuery(<Controlled changes={changes} />);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Rename" }));
	const opened = screen.getByRole("textbox", { name: "Name" });
	await userEvent.type(opened, "{Escape}");
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Assert
	expect(opened).not.toBeInTheDocument();
	expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Aurelia");
	expect(changes).toEqual([false, true]);
});

test.each([
	["Escape", "{Escape}"],
	["an unchanged save", "{Enter}"],
])("%s calls onCancel", async (_, keys) => {
	// Arrange
	let cancels = 0;
	renderWithQuery(
		<Editable
			value="Aurelia"
			aria-label="Name"
			onCancel={() => {
				cancels += 1;
			}}
			onSubmit={async () => {}}
		>
			<EditablePreview />
			<EditableInput />
		</Editable>,
	);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Act
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), keys);

	// Assert
	expect(cancels).toBe(1);
});

test.each([
	["Escape", "{Escape}"],
	["a save", " v2{Enter}"],
])("after %s the preview has focus", async (_, keys) => {
	// Arrange
	renderWithQuery(<Title />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Act
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), keys);

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: /Aurelia/ })).toHaveFocus(),
	);
});

test("a caller's onClick on the preview runs and the preview still opens", async () => {
	// Arrange
	let clicks = 0;
	renderWithQuery(
		<Editable value="Aurelia" aria-label="Name" onSubmit={async () => {}}>
			<EditablePreview
				onClick={() => {
					clicks += 1;
				}}
			/>
			<EditableInput />
		</Editable>,
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));

	// Assert
	expect(clicks).toBe(1);
	expect(screen.getByRole("textbox", { name: "Name" })).toBeVisible();
});

test("a read-only preview forwards its ref and props", () => {
	// Arrange
	let element: HTMLElement | null = null;
	const ignore = (_: string): void => {};

	// Act
	renderWithQuery(
		<Editable value="Aurelia" aria-label="Name" readOnly onSubmit={ignore}>
			<EditablePreview
				ref={(node) => {
					element = node;
				}}
				title="The name"
			/>
		</Editable>,
	);

	// Assert
	expect(element).toHaveTextContent("Aurelia");
	expect(element).toHaveAttribute("title", "The name");
});

test("Escape on a control inside the editor after a refusal drops the draft, so leaving saves nothing more", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(
		<>
			<Title answer="refuse" sent={sent} />
			<button type="button">Outside</button>
		</>,
	);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Name" }),
		" v2{Enter}",
	);
	await waitFor(() =>
		expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
			"Aurelia v2",
		),
	);
	await userEvent.tab();
	expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(screen.getByRole("button", { name: "Outside" }));

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(screen.getByRole("heading", { name: "Aurelia" })).toBeVisible();
	expect(sent).toEqual(["Aurelia v2"]);
});

function Synced({ sent }: { sent: string[] }) {
	const [value, setValue] = useState("Aurelia");
	return (
		<>
			<Editable
				value={value}
				aria-label="Name"
				onSubmit={(next) => {
					sent.push(next);
					setValue(next);
				}}
			>
				<EditablePreview />
				<EditableInput />
				<p>Names are unique within a project.</p>
			</Editable>
			<button type="button" onClick={() => setValue("Aurelia!")}>
				Sync
			</button>
		</>
	);
}

test("a value that changes during a press is what the release compares the draft with", async () => {
	// Arrange
	const sent: string[] = [];
	renderWithQuery(<Synced sent={sent} />);
	await userEvent.click(screen.getByRole("button", { name: "Aurelia" }));
	await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "!");
	const sync = screen.getByRole("button", { name: "Sync" });

	// Act
	fireEvent.pointerDown(screen.getByText("Names are unique within a project."));
	fireEvent.click(sync);
	act(() => sync.focus());
	fireEvent.pointerUp(window);

	// Assert
	expect(sent).toEqual([]);
	expect(screen.getByRole("button", { name: "Aurelia!" })).toBeVisible();
});

test("a caller's aria-describedby joins the preview's own description", () => {
	// Act
	renderWithQuery(
		<Editable value="Aurelia" aria-label="Name" onSubmit={() => {}}>
			<EditablePreview aria-describedby="hint" />
			<EditableInput />
			<p id="hint">Names are unique within a project.</p>
		</Editable>,
	);

	// Assert
	expect(
		screen.getByRole("button", { name: "Aurelia" }),
	).toHaveAccessibleDescription("Edit Name Names are unique within a project.");
});
