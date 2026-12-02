// PROTOTYPE, not to merge: a stand-in for an AI client, to see the view with no client.
// `make -C frontend dev`, then open /mcp-chart-host.html.
import {
	AppBridge,
	PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import type { McpChartData } from "@/features/mcp-chart/mcp-chart-view";

const STARTS = [0, 24, 48, 72, 96, 120, 144];
const SAMPLE: McpChartData = {
	project: "demo",
	name: "three-node",
	chart_type: "stacked-area",
	group_by: ["time", "carrier"],
	values: {
		version_id: "sample",
		results_run_id: "sample",
		expression: "supply(Generator)",
		unit: "MWh",
		varies_over_time: true,
		component_types: ["Generator"],
		aggregate: "sum",
		time: { offset: 0, limit: 168, reduced_by: "sum", starts: STARTS },
		keys: [
			{
				by: "carrier",
				values: ["solar", "wind", "gas"],
				total: 3,
				has_other: false,
			},
		],
		series: [
			{
				groups: [0],
				values: [310, 420, 380, 150, 90, 400, 450],
				negative: null,
			},
			{
				groups: [1],
				values: [520, 300, 610, 700, 250, 180, 330],
				negative: null,
			},
			{
				groups: [2],
				values: [240, 350, 90, 60, 720, 480, 300],
				negative: null,
			},
		],
	},
	timesteps: STARTS.map((_, day) => `2030-01-0${day + 1}T00:00:00`),
	carriers: [
		{ name: "solar", color: "#f9d002", nice_name: "Solar" },
		{ name: "wind", color: "#235ebc", nice_name: "Wind" },
		{ name: "gas", color: "#e05b09", nice_name: "Gas" },
	],
};

const frame = document.getElementById("view") as HTMLIFrameElement;
const status = document.getElementById("status") as HTMLParagraphElement;
const theme = new URLSearchParams(location.search).get("theme") ?? "light";

frame.addEventListener("load", async () => {
	const view = frame.contentWindow;
	if (!view) return;
	const bridge = new AppBridge(
		null,
		{ name: "Test host", version: "0.0.0" },
		{},
		{ hostContext: { theme: theme === "dark" ? "dark" : "light" } },
	);
	bridge.oninitialized = () => {
		status.textContent = "The view connected. Sent the sample answer.";
		void bridge.sendToolResult({
			content: [{ type: "text", text: JSON.stringify(SAMPLE) }],
			structuredContent: { ...SAMPLE },
		});
	};
	bridge.onsizechange = ({ height }) => {
		if (height !== undefined) frame.style.height = `${height}px`;
	};
	await bridge.connect(new PostMessageTransport(view, view));
});
frame.src =
	new URLSearchParams(location.search).get("view") ?? "/mcp-chart.html";
