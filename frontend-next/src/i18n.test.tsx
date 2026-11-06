import { I18nProvider } from "@lingui/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { detectLocale, i18n } from "./i18n";
import { getRouter } from "./router";

afterEach(() => {
	vi.unstubAllGlobals();
});

function stubBrowser(languages: string[], saved: string | null) {
	vi.stubGlobal("navigator", { languages });
	vi.stubGlobal("localStorage", { getItem: () => saved });
}

test("the home page renders its heading from the en-GB catalogue", async () => {
	// Arrange
	const router = getRouter();
	router.update({ ...router.options, history: createMemoryHistory() });
	await router.load();

	// Act
	const html = renderToString(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	);

	// Assert
	expect(html).toContain("<h1>Composer</h1>");
});

test("a saved choice wins over the browser's languages", () => {
	// Arrange
	stubBrowser(["en-GB"], "id");

	// Act
	const locale = detectLocale(["en-GB", "id"]);

	// Assert
	expect(locale).toBe("id");
});

test("a saved choice that is not supported is ignored", () => {
	// Arrange
	stubBrowser(["id"], "fr");

	// Act
	const locale = detectLocale(["en-GB", "id"]);

	// Assert
	expect(locale).toBe("id");
});

test("the first browser language with a supported match wins", () => {
	// Arrange
	stubBrowser(["fr", "id", "en-GB"], null);

	// Act
	const locale = detectLocale(["en-GB", "id"]);

	// Assert
	expect(locale).toBe("id");
});

test("a browser language matches a supported locale of the same language", () => {
	// Arrange
	stubBrowser(["id-ID"], null);

	// Act
	const locale = detectLocale(["en-GB", "id"]);

	// Assert
	expect(locale).toBe("id");
});

test("an exact match wins over another locale of the same language", () => {
	// Arrange
	stubBrowser(["en-US"], null);

	// Act
	const locale = detectLocale(["en-GB", "en-US"]);

	// Assert
	expect(locale).toBe("en-US");
});

test("no match falls back to en-GB", () => {
	// Arrange
	stubBrowser(["fr-FR"], null);

	// Act
	const locale = detectLocale(["en-GB", "id"]);

	// Assert
	expect(locale).toBe("en-GB");
});

test("storage that throws falls through to the browser's languages", () => {
	// Arrange
	vi.stubGlobal("navigator", { languages: ["id"] });
	vi.stubGlobal("localStorage", {
		getItem: () => {
			throw new DOMException("blocked", "SecurityError");
		},
	});

	// Act
	const locale = detectLocale(["en-GB", "id"]);

	// Assert
	expect(locale).toBe("id");
});
