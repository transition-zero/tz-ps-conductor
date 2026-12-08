// PROTOTYPE, delete me. The entry of the throwaway map view.
import { I18nProvider } from "@lingui/react";
import ReactDOM from "react-dom/client";
import { McpMapPrototypeView } from "@/features/mcp-map-prototype/mcp-map-prototype-view";
import { i18n } from "@/i18n";
import "@/styles.css";

const rootElement = document.getElementById("app");
if (!rootElement) {
	throw new Error("Root element #app not found");
}

ReactDOM.createRoot(rootElement).render(
	<I18nProvider i18n={i18n}>
		<McpMapPrototypeView />
	</I18nProvider>,
);
