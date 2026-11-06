import { I18nProvider } from "@lingui/react";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { i18n } from "./i18n";
import { getRouter } from "./router";

test("the home page heading renders through the compiled Lingui macro", async () => {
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
