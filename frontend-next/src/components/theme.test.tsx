import { afterEach, expect, test, vi } from "vitest";
import { ThemeProvider } from "@/components/theme-provider";
import { ThemeToggle } from "@/components/theme-toggle";
import { act, renderWithQuery, screen, userEvent } from "@/test/render";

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
	expect(localStorage.getItem("vite-ui-theme")).toBe("dark");
	expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
});

test("a stored choice is restored", () => {
	// Arrange
	localStorage.setItem("vite-ui-theme", "dark");

	// Act
	renderToggle();

	// Assert
	expect(html).toHaveClass("dark");
});

test("an unknown stored value falls back to System", async () => {
	// Arrange
	localStorage.setItem("vite-ui-theme", "blue");
	stubSystem(true);
	renderToggle();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Theme" }));

	// Assert
	expect(html).toHaveClass("dark");
	expect(await screen.findByRole("radio", { name: "System" })).toBeChecked();
});

test("the theme still switches when storage is blocked", async () => {
	// Arrange
	const blocked = vi
		.spyOn(Storage.prototype, "getItem")
		.mockImplementation(() => {
			throw new DOMException("blocked", "SecurityError");
		});
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});
	renderToggle();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Theme" }));
	await userEvent.click(await screen.findByRole("radio", { name: "Dark" }));

	// Assert
	expect(html).toHaveClass("dark");
	expect(blocked).toHaveBeenCalled();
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

test("on System the theme follows the OS when it changes", () => {
	// Arrange
	let dark = false;
	let onChange = () => {};
	window.matchMedia = ((query: string) => ({
		get matches() {
			return dark;
		},
		media: query,
		addEventListener: (_: string, listener: () => void) => {
			onChange = listener;
		},
		removeEventListener: () => {},
	})) as unknown as typeof window.matchMedia;
	renderToggle();

	// Act
	dark = true;
	act(() => onChange());

	// Assert
	expect(html).toHaveClass("dark");
});
