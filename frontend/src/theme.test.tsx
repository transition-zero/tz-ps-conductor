import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	act,
	renderWithQuery,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "#/test/render";
import { ThemeToggle } from "#/ui/components/theme-toggle";

const originalMatchMedia = window.matchMedia;
let systemDark = false;
let listeners: Array<(event: { matches: boolean }) => void> = [];

function setSystemDark(dark: boolean) {
	systemDark = dark;
	act(() => {
		for (const listener of listeners) listener({ matches: dark });
	});
}

function addListener(...args: unknown[]) {
	listeners.push(args.at(-1) as (typeof listeners)[number]);
}

function removeListener(...args: unknown[]) {
	listeners = listeners.filter((l) => l !== args.at(-1));
}

beforeEach(() => {
	systemDark = false;
	listeners = [];
	window.matchMedia = ((query: string) => ({
		get matches() {
			return systemDark;
		},
		media: query,
		addEventListener: addListener,
		removeEventListener: removeListener,
		addListener,
		removeListener,
	})) as unknown as typeof window.matchMedia;
});

afterEach(() => {
	window.matchMedia = originalMatchMedia;
	document.documentElement.style.colorScheme = "";
});

const html = document.documentElement;

test("choosing dark sets the dark class and keeps the choice", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Switch to dark theme" }),
	);

	// Assert
	expect(html).toHaveClass("dark");
	expect(html).not.toHaveClass("light");
	expect(html.style.colorScheme).toBe("dark");
	expect(localStorage.getItem("theme")).toBe("dark");
	expect(
		screen.getByRole("button", { name: "Switch to light theme" }),
	).toBeInTheDocument();
});

test("choosing light after dark swaps the class", async () => {
	// Arrange
	localStorage.setItem("theme", "dark");
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Switch to light theme" }),
	);

	// Assert
	expect(html).toHaveClass("light");
	expect(html).not.toHaveClass("dark");
	expect(html.style.colorScheme).toBe("light");
	expect(localStorage.getItem("theme")).toBe("light");
});

test("a stored choice is restored on load", async () => {
	// Arrange
	localStorage.setItem("theme", "dark");

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(html).toHaveClass("dark");
	expect(
		await screen.findByRole("button", { name: "Switch to light theme" }),
	).toBeInTheDocument();
});

test("with no choice the page follows the system, including a live change", async () => {
	// Arrange
	systemDark = true;
	await renderWithRouter({ initialLocation: "/projects" });
	expect(html).toHaveClass("dark");

	// Act
	setSystemDark(false);

	// Assert
	expect(html).toHaveClass("light");
	expect(html).not.toHaveClass("dark");
	expect(html.style.colorScheme).toBe("light");
	expect(
		await screen.findByRole("button", { name: "Switch to dark theme" }),
	).toBeInTheDocument();
});

test("a stored explicit choice ignores a system change", async () => {
	// Arrange
	localStorage.setItem("theme", "light");
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	setSystemDark(true);

	// Assert
	expect(html).toHaveClass("light");
	expect(html).not.toHaveClass("dark");
});

test("a storage that throws leaves the theme working", async () => {
	// Arrange
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new Error("blocked");
	});
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new Error("blocked");
	});
	const errors: ErrorEvent[] = [];
	const onError = (event: ErrorEvent) => {
		event.preventDefault();
		errors.push(event);
	};
	window.addEventListener("error", onError);
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Switch to dark theme" }),
	);

	// Assert
	window.removeEventListener("error", onError);
	expect(errors).toEqual([]);
	expect(html).toHaveClass("dark");
	vi.restoreAllMocks();
});

test("the document holds no script element from the app", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	await screen.findByRole("button", { name: "Switch to dark theme" });

	// Assert
	expect(document.querySelectorAll("script")).toHaveLength(0);
});

test("a choice made in another tab is followed", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByRole("button", { name: "Switch to dark theme" });

	// Act
	act(() => {
		window.dispatchEvent(
			new StorageEvent("storage", { key: "theme", newValue: "dark" }),
		);
	});

	// Assert
	expect(html).toHaveClass("dark");
});

test("the toggle outside the theme provider fails loudly", () => {
	// Arrange
	vi.spyOn(console, "error").mockImplementation(() => {});

	// Act
	const render = () => renderWithQuery(<ThemeToggle />);

	// Assert
	expect(render).toThrow("useTheme must be used inside ThemeProvider");
	vi.restoreAllMocks();
});

test("transitions are off while the theme changes and back on after", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });
	const toggle = await screen.findByRole("button", {
		name: "Switch to dark theme",
	});
	const isTransitionRule = (node: Node) =>
		node.textContent?.includes("transition:none");
	const added: Node[] = [];
	const observer = new MutationObserver((records) => {
		for (const record of records) {
			added.push(...[...record.addedNodes].filter(isTransitionRule));
		}
	});
	observer.observe(document.head, { childList: true });

	// Act
	await userEvent.click(toggle);

	// Assert
	observer.disconnect();
	expect(added).toHaveLength(1);
	await waitFor(() => expect(added[0]?.isConnected).toBe(false));
});
