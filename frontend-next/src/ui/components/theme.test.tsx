import { afterEach, expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent } from "@/test/render";
import { ThemeProvider } from "./theme-provider";
import { ThemeToggle } from "./theme-toggle";

const html = document.documentElement;
const originalMatchMedia = window.matchMedia;

function stubSystem(dark: boolean) {
	window.matchMedia = ((query: string) => ({
		matches: dark,
		media: query,
		addEventListener: () => {},
		removeEventListener: () => {},
	})) as unknown as typeof window.matchMedia;
}

afterEach(() => {
	window.matchMedia = originalMatchMedia;
});

test("the toggle switches to dark, keeps the choice and offers light", async () => {
	// Arrange
	renderWithQuery(
		<ThemeProvider>
			<ThemeToggle />
		</ThemeProvider>,
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Switch to dark theme" }),
	);

	// Assert
	expect(html).toHaveClass("dark");
	expect(localStorage.getItem("theme")).toBe("dark");
	expect(
		screen.getByRole("button", { name: "Switch to light theme" }),
	).toBeInTheDocument();
});

test("a stored choice is restored", () => {
	// Arrange
	localStorage.setItem("theme", "dark");

	// Act
	renderWithQuery(
		<ThemeProvider>
			<ThemeToggle />
		</ThemeProvider>,
	);

	// Assert
	expect(html).toHaveClass("dark");
});

test("with no choice the system preference applies", () => {
	// Arrange
	stubSystem(true);

	// Act
	renderWithQuery(
		<ThemeProvider>
			<ThemeToggle />
		</ThemeProvider>,
	);

	// Assert
	expect(html).toHaveClass("dark");
	expect(
		screen.getByRole("button", { name: "Switch to light theme" }),
	).toBeInTheDocument();
});

test("the toggle outside the provider fails loudly", () => {
	// Arrange
	vi.spyOn(console, "error").mockImplementation(() => {});

	// Act
	const render = () => renderWithQuery(<ThemeToggle />);

	// Assert
	expect(render).toThrow("useTheme must be used inside ThemeProvider");
	vi.restoreAllMocks();
});
