import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getGetVersionMockHandler } from "#/sdk/generated/capabilities/capabilities.msw";
import {
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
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

async function fillBug(title: string, description: string) {
	await userEvent.type(screen.getByRole("textbox", { name: "Title" }), title);
	await userEvent.click(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.paste(description);
}

test("a bug report opens a prefilled issue with the page details after the description", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Grid is empty", "Nothing shows.\nSecond line.");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const url = opened();
	expect(`${url.origin}${url.pathname}`).toBe(`${REPO}/issues/new`);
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

test("a rating opens a prefilled discussion in the Feedback category", async () => {
	// Arrange
	await openFeedback();
	await userEvent.click(screen.getByRole("tab", { name: "Rate" }));
	await userEvent.click(screen.getByRole("button", { name: "Thumbs up" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Comment" }),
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

test("a rating with no comment is titled with the thumb and a default", async () => {
	// Arrange
	await openFeedback();
	await userEvent.click(screen.getByRole("tab", { name: "Rate" }));
	await userEvent.click(screen.getByRole("button", { name: "Thumbs down" }));
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Include page details" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const url = opened();
	expect(url.searchParams.get("title")).toBe("👎 Negative feedback");
	expect(url.searchParams.get("body")).toBe("");
});

test("a rating cannot be opened before a thumb is chosen", async () => {
	// Arrange
	await openFeedback();

	// Act
	await userEvent.click(screen.getByRole("tab", { name: "Rate" }));

	// Assert
	const panel = await screen.findByRole("tabpanel", { name: "Rate" });
	expect(
		within(panel).getByRole("button", { name: "Open on GitHub" }),
	).toBeDisabled();
});

test("a very long description is cut so the link stays short and the page details remain", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Too long", "漢".repeat(20_000));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));

	// Assert
	const raw = openedLink();
	expect(raw.length).toBeLessThan(8000);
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

test("what was typed is still there after the popover is closed and reopened", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Grid is empty", "Nothing shows.");
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Include page details" }),
	);
	await userEvent.click(screen.getByRole("tab", { name: "Rate" }));
	await userEvent.click(screen.getByRole("button", { name: "Thumbs up" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Comment" }),
		"Nice",
	);

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("tab")).toBeNull());
	await userEvent.click(screen.getByRole("button", { name: "Feedback" }));

	// Assert
	await userEvent.click(
		await screen.findByRole("tab", { name: "Report a bug" }),
	);
	expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue(
		"Grid is empty",
	);
	expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue(
		"Nothing shows.",
	);
	expect(
		screen.getByRole("checkbox", { name: "Include page details" }),
	).not.toBeChecked();
	await userEvent.click(screen.getByRole("tab", { name: "Rate" }));
	expect(await screen.findByRole("textbox", { name: "Comment" })).toHaveValue(
		"Nice",
	);
	expect(screen.getByRole("button", { name: "Thumbs up" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("Clear empties the tab", async () => {
	// Arrange
	await openFeedback();
	await fillBug("Grid is empty", "Nothing shows.");
	await userEvent.click(
		screen.getByRole("checkbox", { name: "Include page details" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Clear" }));

	// Assert
	expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("");
	expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("");
	expect(
		screen.getByRole("checkbox", { name: "Include page details" }),
	).toBeChecked();
});

test("Clear on the Rate tab drops the thumb and the comment", async () => {
	// Arrange
	await openFeedback();
	await userEvent.click(screen.getByRole("tab", { name: "Rate" }));
	await userEvent.click(screen.getByRole("button", { name: "Thumbs up" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Comment" }),
		"Nice",
	);

	// Act
	const panel = await screen.findByRole("tabpanel", { name: "Rate" });
	await userEvent.click(within(panel).getByRole("button", { name: "Clear" }));

	// Assert
	expect(screen.getByRole("textbox", { name: "Comment" })).toHaveValue("");
	expect(screen.getByRole("button", { name: "Thumbs up" })).toHaveAttribute(
		"aria-pressed",
		"false",
	);
});
