import { I18nProvider } from "@lingui/react";
import { QueryClient } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import ReactDOM from "react-dom/client";
import { registerGridModules } from "./components/data-grid";
import { DevTools } from "./devtools";
import { i18n } from "./i18n";
import { getRouter } from "./router";

await registerGridModules();

const queryClient = new QueryClient();
const router = getRouter(queryClient);

const rootElement = document.getElementById("app");
if (!rootElement) {
	throw new Error("Root element #app not found");
}

if (!rootElement.innerHTML) {
	const root = ReactDOM.createRoot(rootElement);
	root.render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
			<DevTools queryClient={queryClient} router={router} />
		</I18nProvider>,
	);
}
