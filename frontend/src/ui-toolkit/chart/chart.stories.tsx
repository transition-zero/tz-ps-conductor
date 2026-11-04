import type { Meta, StoryObj } from "@storybook/react-vite";
import { ThemeProvider } from "@transitionzero/ui/components/theme-provider";
import { ThemeToggle } from "@transitionzero/ui/components/theme-toggle";
import { expect, userEvent, waitFor } from "storybook/test";
import { Chart } from "./chart";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"].map((month, i) => ({
	month,
	solar: [12, 18, 31, 44, 52, 58][i],
	wind: [61, 55, 48, 39, 33, 30][i],
}));

function token(name: string): number[] {
	const probe = document.createElement("i");
	probe.style.color = `var(${name})`;
	document.body.append(probe);
	const rgb = getComputedStyle(probe).color;
	probe.remove();
	return (rgb.match(/\d+/g) ?? []).slice(0, 3).map(Number);
}

function draws(root: HTMLElement, [r, g, b]: number[]): boolean {
	return [...root.querySelectorAll("canvas")].some((canvas) => {
		const context = canvas.getContext("2d");
		if (context === null || canvas.width === 0) {
			return false;
		}
		const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
		for (let at = 0; at < data.length; at += 4) {
			if (data[at] === r && data[at + 1] === g && data[at + 2] === b) {
				return true;
			}
		}
		return false;
	});
}

async function drawsFirstSeriesInChart1(root: HTMLElement) {
	const chart = root.querySelector<HTMLElement>("[data-slot=chart]");
	await expect(chart).not.toBeNull();
	// Outside waitFor: the probe changes the DOM, which reruns waitFor's callback.
	const chart1 = token("--chart-1");
	await waitFor(() => expect(draws(chart as HTMLElement, chart1)).toBe(true), {
		timeout: 5000,
	});
}

const meta = {
	component: Chart,
	tags: ["draft"],
	decorators: [
		(Story, { globals }) => {
			localStorage.setItem("theme", globals.theme ?? "light");
			return (
				<ThemeProvider>
					<div className="w-160">
						<Story />
					</div>
				</ThemeProvider>
			);
		},
	],
} satisfies Meta<typeof Chart>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Line: Story = {
	args: {
		options: {
			data: MONTHS,
			series: [
				{ type: "line", xKey: "month", yKey: "solar", yName: "Solar" },
				{ type: "line", xKey: "month", yKey: "wind", yName: "Wind" },
			],
		},
	},
	play: async ({ canvasElement }) => {
		await drawsFirstSeriesInChart1(canvasElement);
	},
};

export const Bar: Story = {
	args: {
		options: {
			data: MONTHS,
			series: [
				{ type: "bar", xKey: "month", yKey: "solar", yName: "Solar" },
				{ type: "bar", xKey: "month", yKey: "wind", yName: "Wind" },
			],
		},
	},
	play: async ({ canvasElement }) => {
		await drawsFirstSeriesInChart1(canvasElement);
	},
};

export const FollowsTheTheme: Story = {
	args: Bar.args,
	render: (args) => (
		<>
			<ThemeToggle />
			<Chart {...args} />
		</>
	),
	play: async ({ canvas, canvasElement }) => {
		await drawsFirstSeriesInChart1(canvasElement);
		const dark = document.documentElement.classList.contains("dark");
		await userEvent.click(canvas.getByRole("button", { name: /Switch to/ }));
		await waitFor(() =>
			expect(document.documentElement.classList.contains("dark")).toBe(!dark),
		);
		await drawsFirstSeriesInChart1(canvasElement);
	},
};
