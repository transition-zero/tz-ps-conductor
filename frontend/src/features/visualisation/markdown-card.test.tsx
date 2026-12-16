import { useState } from "react";
import { expect, test } from "vitest";
import {
	MarkdownCard,
	MarkdownCardEditor,
} from "@/features/visualisation/markdown-card";
import {
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

function Editing({ initial = "" }: { initial?: string }) {
	const [markdown, setMarkdown] = useState(initial);
	return (
		<>
			<MarkdownCardEditor
				card={{ markdown }}
				name="Notes"
				onChange={setMarkdown}
			/>
			<output data-testid="stored">{markdown}</output>
		</>
	);
}

const stored = () => screen.getByTestId("stored").textContent;

async function editing(initial?: string) {
	renderWithQuery(<Editing initial={initial} />);
	const box = await screen.findByRole("textbox", { name: "Notes" });
	await waitFor(() => expect(box).toHaveFocus());
	return box;
}

// The editor takes typing at its own selection; a click would measure the page.
const type = (box: HTMLElement, text: string) =>
	userEvent.type(box, text, { skipClick: true });

const tool = (name: string) => screen.getByRole("button", { name });

test("Markdown shortcuts make a heading, a list and bold as they are typed, stored as Markdown", async () => {
	// Arrange
	const box = await editing();

	// Act
	await type(box, "# Title{Enter}- one{Enter}{Enter}**x** and *y*");

	// Assert
	expect(within(box).getByRole("heading", { level: 1 })).toHaveTextContent(
		"Title",
	);
	expect(within(box).getByRole("listitem")).toHaveTextContent("one");
	expect(box.querySelector("strong")).toHaveTextContent("x");
	expect(box.querySelector("em")).toHaveTextContent("y");
	expect(stored()).toBe("# Title\n\n- one\n\n**x** and *y*");
});

test.each([
	["Bold", "strong", "**word**"],
	["Italic", "em", "*word*"],
	["Strikethrough", "s", "~~word~~"],
	["Code", "code", "`word`"],
])(
	"%s applies its mark to the selection and shows pressed",
	async (name, tag, markdown) => {
		// Arrange
		const box = await editing("word");
		await type(box, "{Control>}a{/Control}");
		expect(tool(name)).toHaveAttribute("aria-pressed", "false");

		// Act
		await userEvent.click(tool(name));

		// Assert
		expect(box.querySelector(tag)).toHaveTextContent("word");
		expect(tool(name)).toHaveAttribute("aria-pressed", "true");
		expect(stored()).toBe(markdown);
	},
);

test.each([
	["Quote", "blockquote", "> word"],
	["Code block", "pre", "```\nword\n```"],
])(
	"%s turns the line into its block and shows pressed",
	async (name, tag, markdown) => {
		// Arrange
		const box = await editing("word");

		// Act
		await userEvent.click(tool(name));

		// Assert
		expect(box.querySelector(tag)).toHaveTextContent("word");
		expect(tool(name)).toHaveAttribute("aria-pressed", "true");
		expect(stored()).toBe(markdown);
	},
);

test.each([
	["Heading", "Heading 2", "h2", "## word"],
	["List", "Bulleted", "ul", "- word"],
	["List", "Numbered", "ol", "1. word"],
	["List", "Task", "ul[data-type=taskList]", "- [ ] word"],
])(
	"%s ▾ %s makes the line one and shows pressed",
	async (menu, item, selector, markdown) => {
		// Arrange
		const box = await editing("word");

		// Act
		await userEvent.click(tool(menu));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: new RegExp(`^${item}`) }),
		);

		// Assert
		expect(box.querySelector(selector)).toHaveTextContent("word");
		expect(tool(menu)).toHaveAttribute("aria-pressed", "true");
		expect(stored()).toBe(markdown);
	},
);

test("Insert a table adds a 3 by 3 table with a header row", async () => {
	// Arrange
	const box = await editing("word");

	// Act
	await userEvent.click(tool("Insert a table"));

	// Assert
	const table = within(box).getByRole("table");
	expect(within(table).getAllByRole("row")).toHaveLength(3);
	expect(within(table).getAllByRole("columnheader")).toHaveLength(3);
	expect(within(table).getAllByRole("cell")).toHaveLength(6);
});

test("Insert a divider adds a rule", async () => {
	// Arrange
	const box = await editing("word");

	// Act
	await userEvent.click(tool("Insert a divider"));

	// Assert
	expect(box.querySelector("hr")).not.toBeNull();
	expect(stored()).toContain("---");
});

test("Link sets the selection's link from its URL field, and shows pressed", async () => {
	// Arrange
	const box = await editing("word");
	await type(box, "{Control>}a{/Control}");

	// Act
	await userEvent.click(tool("Link"));
	await userEvent.type(
		await screen.findByRole("textbox", { name: "URL" }),
		"example.org{Enter}",
	);

	// Assert
	expect(within(box).getByRole("link", { name: "word" })).toHaveAttribute(
		"href",
		"https://example.org",
	);
	expect(tool("Link")).toHaveAttribute("aria-pressed", "true");
	expect(stored()).toBe("[word](https://example.org)");
});

test("pasted Markdown text becomes rich text", async () => {
	// Arrange
	const box = await editing();

	// Act
	await userEvent.paste("## Findings\n\n- **solar** grows");

	// Assert
	expect(within(box).getByRole("heading", { level: 2 })).toHaveTextContent(
		"Findings",
	);
	expect(within(box).getByRole("listitem")).toHaveTextContent("solar grows");
	expect(stored()).toBe("## Findings\n\n- **solar** grows");
});

test("the only text under the card is its character count", async () => {
	// Arrange
	const box = await editing();

	// Act
	await type(box, "Hello");

	// Assert
	const card = screen.getByRole("region", { name: "Notes" });
	const below = [...(card.parentElement?.children ?? [])].filter(
		(each) => each !== card,
	);
	expect(below.map((each) => each.textContent)).toEqual([
		"5 of 10,000 characters",
	]);
});

test("typing stops at 10,000 characters", async () => {
	// Arrange
	const box = await editing("a".repeat(9_998));

	// Act
	await type(box, "bcd");

	// Assert
	expect(stored()).toHaveLength(10_000);
	expect(screen.getByText("10,000 of 10,000 characters")).toBeVisible();
});

test("an empty card shows the placeholder", async () => {
	// Act
	const box = await editing();

	// Assert
	expect(box.querySelector("p")).toHaveAttribute(
		"data-placeholder",
		"Type # and a space for a heading, or - and a space for a list",
	);
});

// Tiptap's own form: it pads a table's columns and sets a table apart by two blank lines.
const STORED = [
	"# Capacity",
	"",
	"- solar",
	"- wind",
	"",
	"- [x] built",
	"- [ ] priced",
	"",
	"",
	"| Carrier | GW   |",
	"| ------- | ---- |",
	"| Solar   | 14.2 |",
	"",
	"",
	"See [the plan](https://example.org/plan).",
].join("\n");

test("stored Markdown reads into the card as its elements, and links open in a new tab", async () => {
	// Act
	renderWithQuery(<MarkdownCard card={{ markdown: STORED }} name="Capacity" />);

	// Assert
	const card = await screen.findByRole("region", { name: "Capacity" });
	await within(card).findByRole("heading", { level: 1, name: "Capacity" });
	expect(within(card).getAllByRole("listitem")).toHaveLength(4);
	expect(within(card).getAllByRole("checkbox")).toHaveLength(2);
	expect(within(card).getByRole("checkbox", { checked: true })).toBeTruthy();
	expect(within(card).getByRole("table")).toHaveTextContent("Solar14.2");
	const link = within(card).getByRole("link", { name: "the plan" });
	expect(link).toHaveAttribute("href", "https://example.org/plan");
	expect(link).toHaveAttribute("target", "_blank");
	expect(link).toHaveAttribute("rel", "noreferrer");
	expect(card.querySelector("[contenteditable=true]")).toBeNull();
});

test("stored Markdown writes back unchanged from the editor", async () => {
	// Arrange
	const box = await editing(STORED);

	// Act
	await type(box, "!{Backspace}");

	// Assert
	expect(stored()).toBe(STORED);
});

test("HTML in stored Markdown draws nothing, and only http, https and mailto become links", async () => {
	// Act
	renderWithQuery(
		<MarkdownCard
			card={{
				markdown: [
					"Before <script>window.ran = true</script> after",
					"",
					'<img src="x.png" onerror="window.ran = true">',
					"",
					"[bad](javascript:alert(1)) [mail](mailto:a@example.org)",
				].join("\n"),
			}}
			name="Notes"
		/>,
	);

	// Assert
	const card = await screen.findByRole("region", { name: "Notes" });
	await within(card).findByText(/Before/);
	expect(card.querySelector("script, img")).toBeNull();
	expect(within(card).queryByRole("link", { name: "bad" })).toBeNull();
	expect(within(card).getByRole("link", { name: "mail" })).toHaveAttribute(
		"href",
		"mailto:a@example.org",
	);
	expect((window as { ran?: boolean }).ran).toBeUndefined();
});
