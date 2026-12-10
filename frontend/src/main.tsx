import { I18nProvider } from "@lingui/react";
import { RouterProvider } from "@tanstack/react-router";
import ReactDOM from "react-dom/client";
import { registerGridModules } from "@/components/data-grid";
import { DevTools } from "@/devtools";
import { i18n } from "@/i18n";
import { createQueryClient } from "@/lib/query-client";
import { getRouter } from "@/router";
import { LucideProvider } from "@/ui/icons";
import { Toaster } from "@/ui/toast";

await registerGridModules();

const queryClient = createQueryClient();
const router = getRouter(queryClient);

const rootElement = document.getElementById("app");
if (!rootElement) {
	throw new Error("Root element #app not found");
}

if (!rootElement.innerHTML) {
	const root = ReactDOM.createRoot(rootElement);
	root.render(
		<I18nProvider i18n={i18n}>
			<LucideProvider strokeWidth={1.75}>
				<Toaster>
					<RouterProvider router={router} />
				</Toaster>
			</LucideProvider>
			<DevTools queryClient={queryClient} router={router} />
		</I18nProvider>,
	);
}
