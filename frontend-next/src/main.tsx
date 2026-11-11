import { I18nProvider } from "@lingui/react";
import { TanStackDevtools } from "@tanstack/react-devtools";
import { QueryClient } from "@tanstack/react-query";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import { RouterProvider } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import ReactDOM from "react-dom/client";
import { registerGridModules } from "./components/data-grid";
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
			<TanStackDevtools
				config={{ position: "bottom-right", hideUntilHover: true }}
				plugins={[
					{
						name: "TanStack Query",
						render: <ReactQueryDevtoolsPanel client={queryClient} />,
					},
					{
						name: "TanStack Router",
						render: <TanStackRouterDevtoolsPanel router={router} />,
					},
				]}
			/>
		</I18nProvider>,
	);
}
