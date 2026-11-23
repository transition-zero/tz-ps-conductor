import { getGetVersionMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, waitFor } from "#/test/render";
import { server } from "#/test/server";

const REPO = "https://github.com/transition-zero/tz-ps-composer";

let open: ReturnType<typeof vi.fn>;

beforeEach(() => {
	open = vi.fn();
	vi.stubGlobal("open", open);
	server.use(
		getGetVersionMockHandler({
			version: "1.2.3",
			channel: "stable",
			newer_release: null,
		}),
		getListProjectsMockHandler(projectPage([project("Iberia 2035")])),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	delete window.desktop;
});

async function openFeedback(location = "/projects") {
	const view = await renderWithRouter({ initialLocation: location });
	await userEvent.click(
		await screen.findByRole("button", { name: "Feedback" }),
	);
	return view;
}

function openedLink(): string {
	expect(open).toHaveBeenCalledTimes(1);
	return String(open.mock.calls[0]?.[0]);
}

function opened(): URL {
	return new URL(openedLink());
}

async function choose(name: string) {
	await userEvent.click(await screen.findByRole("tab", { name }));
}

async function fillBug(title: string, description: string) {
	await userEvent.type(screen.getByRole("textbox", { name: "Title" }), title);
	await userEvent.click(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.paste(description);
}

test("Report a bug is the chosen segment when the popover opens", async () => {
	// Arrange
	await openFeedback();

	// Assert
	expect(screen.getByRole("tab", { name: "Bug" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(screen.getByRole("textbox", { name: "Title" })).toBeVisible();
});

test("a bug report opens a prefilled issue labelled as a bug, with the page details after the description", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Grid is empty", "Nothing shows.\nSecond line.");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const url = opened();
	expect(`${url.origin}${url.pathname}`).toBe(`${REPO}/issues/new`);
	expect(url.searchParams.get("labels")).toBe("type:bug");
	expect(url.searchParams.get("title")).toBe("Grid is empty");
	const body = url.searchParams.get("body") ?? "";
	expect(body.startsWith("Nothing shows.\nSecond line.")).toBe(true);
	expect(body).toContain("App version: 1.2.3");
	expect(body).toContain("Web app");
	expect(body).toContain("/projects");
	expect(body).toContain(navigator.userAgent);
	expect(open.mock.calls[0]?.[1]).toBe("_blank");
});

test("a bug report without page details carries only the description", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Grid is empty", "Nothing shows.");
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Include page details" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	expect(opened().searchParams.get("body")).toBe("Nothing shows.");
});

test("a bug report cannot be opened without a title", async () => {
	// Arrange
	await openFeedback();

	// Assert
	expect(screen.getByRole("button", { name: "Open on GitHub" })).toBeDisabled();
});

test("a feature request opens a discussion in the Ideas category, with page details off by default", async () => {
	// Arrange
	await openFeedback();
	await choose("Idea");
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Title" }),
		"Export to Excel",
	);
	await userEvent.click(
		screen.getByRole("textbox", { name: "What would you like to do?" }),
	);
	await userEvent.paste("Download a network as a workbook.");
	const details = screen.getByRole("checkbox", {
		name: "Include page details",
	});
	expect(details).not.toBeChecked();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const url = opened();
	expect(`${url.origin}${url.pathname}`).toBe(`${REPO}/discussions/new`);
	expect(url.searchParams.get("category")).toBe("ideas");
	expect(url.searchParams.get("title")).toBe("Export to Excel");
	expect(url.searchParams.get("body")).toBe(
		"Download a network as a workbook.",
	);
});

test("a feature request with page details ticked carries them", async () => {
	// Arrange
	await openFeedback();
	await choose("Idea");
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Title" }),
		"Export to Excel",
	);
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Include page details" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	expect(opened().searchParams.get("body")).toContain("App version: 1.2.3");
});

test("a rating opens a prefilled discussion in the Feedback category", async () => {
	// Arrange
	await openFeedback();
	await choose("Like");
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Comment" }),
		"Importing from CSV was easy{Enter}Really.",
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const url = opened();
	expect(`${url.origin}${url.pathname}`).toBe(`${REPO}/discussions/new`);
	expect(url.searchParams.get("category")).toBe("feedback");
	expect(url.searchParams.get("title")).toBe("👍 Importing from CSV was easy");
	const body = url.searchParams.get("body") ?? "";
	expect(body.startsWith("Importing from CSV was easy\nReally.")).toBe(true);
	expect(body).toContain("App version: 1.2.3");
});

test("a thumbs down with no comment is titled with the thumb and a default", async () => {
	// Arrange
	await openFeedback();
	await choose("Dislike");
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Include page details" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const url = opened();
	expect(url.searchParams.get("category")).toBe("feedback");
	expect(url.searchParams.get("title")).toBe("👎 Negative feedback");
	expect(url.searchParams.get("body")).toBe("");
});

test("the arrow keys move between the segments", async () => {
	// Arrange
	await openFeedback();
	screen.getByRole("tab", { name: "Bug" }).focus();

	// Act
	await userEvent.keyboard("{ArrowRight}");

	// Assert
	expect(screen.getByRole("tab", { name: "Idea" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await userEvent.keyboard("{ArrowRight}{ArrowRight}");
	expect(screen.getByRole("tab", { name: "Dislike" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("the chosen segment's full name is shown under the bar", async () => {
	// Arrange
	await openFeedback();

	// Act
	await choose("Dislike");

	// Assert
	expect(await screen.findByTestId("feedback-choice")).toHaveTextContent(
		"Thumbs down",
	);
});

test("a very long description is cut so the link stays short and the page details remain", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Too long", "漢".repeat(20_000));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	expect(openedLink().length).toBeLessThan(8000);
	expect(opened().searchParams.get("body")).toContain("App version: 1.2.3");
});

test("on a network page the details name the framework and the route, never the project or network", async () => {
	// Arrange
	const BASE = network("Iberia 2035", "iberia-base", { framework: "PyPSA" });
	server.use(
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(networkPage([BASE])),
		getGetNetworkMockHandler(BASE),
		getListNetworkVersionsMockHandler({ items: [] }),
	);
	await openFeedback("/projects/Iberia%202035/networks/iberia-base");
	await fillBug("Odd", "Seen here.");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const body = opened().searchParams.get("body") ?? "";
	expect(body).toContain("Framework: PyPSA");
	expect(body).toContain("/projects/$project/networks/$name");
	expect(body).not.toContain("Iberia");
	expect(body).not.toContain("iberia-base");
});

test("a name the user types is kept", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Problem with Iberia 2035", "It broke.");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	expect(opened().searchParams.get("title")).toBe("Problem with Iberia 2035");
});

test("in the desktop app the details say so", async () => {
	// Arrange
	window.desktop = {};
	await openFeedback();
	await fillBug("Odd", "Seen here.");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	expect(opened().searchParams.get("body")).toContain("Desktop app");
});

test("switching segments keeps each draft", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Grid is empty", "Nothing shows.");

	// Act
	await choose("Idea");
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Title" }),
		"Export",
	);
	await choose("Like");
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Comment" }),
		"Nice",
	);
	await choose("Dislike");
	expect(await screen.findByRole("textbox", { name: "Comment" })).toHaveValue(
		"",
	);

	// Assert
	await choose("Bug");
	expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue(
		"Grid is empty",
	);
	expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue(
		"Nothing shows.",
	);
	await choose("Idea");
	expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue(
		"Export",
	);
	await choose("Like");
	expect(await screen.findByRole("textbox", { name: "Comment" })).toHaveValue(
		"Nice",
	);
});

test("what was typed, and the chosen segment, are still there after the popover is closed and reopened", async () => {
	// Arrange
	await openFeedback();
	await choose("Idea");
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Title" }),
		"Export",
	);
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Include page details" }),
	);

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("tab")).toBeNull());
	await userEvent.click(screen.getByRole("button", { name: "Feedback" }));

	// Assert
	expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue(
		"Export",
	);
	expect(
		screen.getByRole("checkbox", { name: "Include page details" }),
	).toBeChecked();
});

test("Clear empties the current segment only", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Grid is empty", "Nothing shows.");
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Include page details" }),
	);
	await choose("Like");
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Comment" }),
		"Nice",
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Clear" }));

	// Assert
	expect(screen.getByRole("textbox", { name: "Comment" })).toHaveValue("");
	await choose("Bug");
	expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue(
		"Grid is empty",
	);
	await waitFor(() =>
		expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull(),
	);
	await userEvent.click(screen.getByRole("button", { name: "Clear" }));
	expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("");
	expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("");
	expect(
		screen.getByRole("checkbox", { name: "Include page details" }),
	).toBeChecked();
});

test("each segment's accessible name contains the text it shows", async () => {
	// Arrange
	await openFeedback();

	// Act
	const tabs = screen.getAllByRole("tab");

	// Assert
	expect(tabs).toHaveLength(4);
	for (const tab of tabs) {
		const shown = (tab.textContent ?? "").trim();
		expect(screen.getByRole("tab", { name: new RegExp(shown) })).toBe(tab);
	}
});
