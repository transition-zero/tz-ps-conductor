// PROTOTYPE, not to merge: the entry of the MCP Apps view that draws show_chart's answer.
import { I18nProvider } from "@lingui/react";
import ReactDOM from "react-dom/client";
import { McpChartView } from "@/features/mcp-chart/mcp-chart-view";
import { i18n } from "@/i18n";
import { TooltipProvider } from "@/ui/tooltip";
import "@/styles.css";

const rootElement = document.getElementById("app");
if (!rootElement) {
	throw new Error("Root element #app not found");
}

ReactDOM.createRoot(rootElement).render(
	<I18nProvider i18n={i18n}>
		<TooltipProvider>
			<McpChartView />
		</TooltipProvider>
	</I18nProvider>,
);
