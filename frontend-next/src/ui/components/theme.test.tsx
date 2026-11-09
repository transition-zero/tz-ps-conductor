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

function renderToggle() {
	renderWithQuery(
		<ThemeProvider>
			<ThemeToggle />
		</ThemeProvider>,
	);
}

afterEach(() => {
	window.matchMedia = originalMatchMedia;
	vi.restoreAllMocks();
});

test("picking Dark in the menu switches to dark and keeps the choice", async () => {
	// Arrange
	renderToggle();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Theme" }));
	await userEvent.click(await screen.findByRole("radio", { name: "Dark" }));

	// Assert
	expect(html).toHaveClass("dark");
	expect(localStorage.getItem("theme")).toBe("dark");
	expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
});

test("a stored choice is restored", () => {
	// Arrange
	localStorage.setItem("theme", "dark");

	// Act
	renderToggle();

	// Assert
	expect(html).toHaveClass("dark");
});

test("with no choice System is picked and the system preference applies", async () => {
	// Arrange
	stubSystem(true);
	renderToggle();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Theme" }));

	// Assert
	expect(html).toHaveClass("dark");
	expect(await screen.findByRole("radio", { name: "System" })).toBeChecked();
});

test("the toggle outside the provider fails loudly", () => {
	// Arrange
	vi.spyOn(console, "error").mockImplementation(() => {});

	// Act
	const render = () => renderWithQuery(<ThemeToggle />);

	// Assert
	expect(render).toThrow("useTheme must be used inside ThemeProvider");
});
