import { expect, test, vi } from "vitest";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const broken = vi.hoisted(() => ({ page: false, shell: false }));

vi.mock("@/features/networks/networks-page", async (original) => {
	const actual =
		await original<typeof import("@/features/networks/networks-page")>();
	return {
		...actual,
		NetworksPage: () => {
			if (broken.page) throw new TypeError("Cannot read 'toLowerCase'");
			return <h1>Networks drawn</h1>;
		},
	};
});

vi.mock("@/features/welcome/welcome-dialog", () => ({
	WelcomeDialog: () => {
		if (broken.shell) throw new TypeError("Cannot read 'map'");
		return null;
	},
}));

test("a page that throws is drawn inside the shell, and Try again draws it again", async () => {
	// Arrange
	broken.page = true;
	broken.shell = false;
	await renderWithRouter({ initialLocation: "/networks" });
	const alert = await screen.findByRole("alert");

	// Assert
	expect(alert).toHaveTextContent("This page could not be loaded");
	expect(alert).toHaveTextContent("Cannot read 'toLowerCase'");
	expect(screen.getByRole("banner")).toBeVisible();

	// Act
	broken.page = false;
	await userEvent.click(
		within(alert).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(await screen.findByText("Networks drawn")).toBeVisible();
});

test("a throw in the shell itself fills the window and offers Reload", async () => {
	// Arrange
	broken.page = false;
	broken.shell = true;
	const reload = vi.fn();
	vi.spyOn(window, "location", "get").mockReturnValue({
		...window.location,
		reload,
	});
	await renderWithRouter({ initialLocation: "/networks" });
	const alert = await screen.findByRole("alert");

	// Assert
	expect(alert).toHaveTextContent("Conductor ran into a problem");
	expect(alert).toHaveTextContent("Cannot read 'map'");
	expect(screen.queryByRole("banner")).toBeNull();

	// Act
	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	await waitFor(() => expect(reload).toHaveBeenCalledOnce());
});

test("a code file that fails to load asks for a reload over the app, keeping it, and a module that throws does not", async () => {
	// Arrange
	broken.page = false;
	broken.shell = false;
	await renderWithRouter({ initialLocation: "/networks" });
	await screen.findByText("Networks drawn");
	const preloadError = (payload: Error) =>
		Object.assign(new Event("vite:preloadError"), { payload });

	// Act
	act(() => {
		window.dispatchEvent(preloadError(new TypeError("x is not a function")));
	});

	// Assert
	expect(screen.queryByRole("alert")).toBeNull();
	expect(screen.getByText("Networks drawn").closest("[inert]")).toBeNull();

	// Act
	act(() => {
		window.dispatchEvent(
			preloadError(
				new TypeError(
					"Failed to fetch dynamically imported module: /assets/map.js",
				),
			),
		);
	});

	// Assert
	const alert = screen.getByRole("alert");
	expect(alert).toHaveTextContent("Part of Conductor couldn't be loaded");
	expect(alert).toHaveTextContent("Reload to continue. Your drafts are kept.");
	expect(within(alert).getByRole("button", { name: "Reload" })).toBeVisible();
	expect(screen.getByText("Networks drawn").closest("[inert]")).not.toBeNull();
});
