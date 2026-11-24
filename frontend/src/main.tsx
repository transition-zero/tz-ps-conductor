import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import ReactDOM from "react-dom/client";
import { registerGridModules } from "./lib/data-grid";
import { renameStorage } from "./rename-storage";
import { createQueryClient, getRouter } from "./router";

renameStorage();

const queryClient = createQueryClient();
const router = getRouter(queryClient);

const rootElement = document.getElementById("app");
if (!rootElement) {
	throw new Error("Root element #app not found");
}

await registerGridModules();

if (!rootElement.innerHTML) {
	const root = ReactDOM.createRoot(rootElement);
	root.render(
		<QueryClientProvider client={queryClient}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
}
