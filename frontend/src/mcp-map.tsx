import { I18nProvider } from "@lingui/react";
import ReactDOM from "react-dom/client";
import { McpMapView } from "@/features/mcp-map/mcp-map-view";
import { i18n } from "@/i18n";
import "@/styles.css";

const rootElement = document.getElementById("app");
if (!rootElement) {
	throw new Error("Root element #app not found");
}

ReactDOM.createRoot(rootElement).render(
	<I18nProvider i18n={i18n}>
		<McpMapView />
	</I18nProvider>,
);
