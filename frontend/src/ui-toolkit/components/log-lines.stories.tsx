import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, waitFor } from "storybook/test";
import { Badge } from "./badge";
import {
	LogLine,
	LogLineLevel,
	LogLineMessage,
	LogLines,
	LogLinesFilter,
	LogLinesList,
	LogLineTime,
} from "./log-lines";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group";

type Level = "info" | "warn" | "error";

const LINES: { time: string; level: Level; text: string }[] = [
	{ time: "0.10s", level: "info", text: "Reading the model from disk" },
	{ time: "0.12s", level: "info", text: "Solving with the default method" },
	{ time: "0.22s", level: "info", text: "Writing constraints. 0%" },
	{
		time: "0.27s",
		level: "warn",
		text: "Coefficient range is wide: [1e-03, 8e+03]",
	},
	{ time: "0.35s", level: "info", text: "Writing constraints. 50%" },
	{ time: "0.41s", level: "info", text: "Writing constraints. 100%" },
	{
		time: "0.47s",
		level: "info",
		text: "Presolve removed 101 rows and 37 columns",
	},
	{ time: "0.53s", level: "error", text: "The model is infeasible" },
	...Array.from({ length: 16 }, (_, step) => ({
		time: `${(0.6 + step / 10).toFixed(2)}s`,
		level: "info" as const,
		text: `Iteration ${step + 1}: objective 3.845e6`,
	})),
];

function RunPanel({ showLevel = false }: { showLevel?: boolean }) {
	const [level, setLevel] = useState("all");
	const shown =
		level === "all" ? LINES : LINES.filter((line) => line.level === level);
	return (
		<LogLines className="w-[750px]">
			<LogLinesFilter>
				<ToggleGroup
					variant="segmented"
					aria-label="Level"
					value={[level]}
					onValueChange={(next) => {
						const [chosen] = next;
						if (chosen) setLevel(chosen);
					}}
				>
					<ToggleGroupItem value="all">All</ToggleGroupItem>
					<ToggleGroupItem value="info">Info</ToggleGroupItem>
					<ToggleGroupItem value="warn">Warn</ToggleGroupItem>
					<ToggleGroupItem value="error">Error</ToggleGroupItem>
				</ToggleGroup>
				<Badge>Streaming</Badge>
			</LogLinesFilter>
			<LogLinesList aria-label="Solver log" className="h-[300px]">
				{shown.map((line) => (
					<LogLine key={line.time} level={line.level}>
						<LogLineTime>{line.time}</LogLineTime>
						{showLevel && <LogLineLevel>{line.level}</LogLineLevel>}
						<LogLineMessage>{line.text}</LogLineMessage>
					</LogLine>
				))}
			</LogLinesList>
		</LogLines>
	);
}

const meta = {
	component: RunPanel,
	tags: ["draft"],
} satisfies Meta<typeof RunPanel>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	parameters: { a11y: { test: "todo" } },
	play: async ({ canvas, canvasElement }) => {
		const log = canvas.getByRole("log", { name: "Solver log" });
		const viewport = canvasElement.querySelector(
			"[data-slot=scroll-area-viewport]",
		) as HTMLElement;
		const info = canvasElement.querySelector(
			"[data-slot=log-line][data-level=info]",
		) as HTMLElement;
		const warn = canvasElement.querySelector(
			"[data-slot=log-line][data-level=warn]",
		) as HTMLElement;
		const error = canvasElement.querySelector(
			"[data-slot=log-line][data-level=error]",
		) as HTMLElement;

		await expect(log).toBeVisible();
		await expect(canvas.getAllByRole("listitem")).toHaveLength(LINES.length);
		await expect(getComputedStyle(info).fontFamily).toMatch(/^"?Figtree/);
		await expect(getComputedStyle(info).fontVariantNumeric).toContain(
			"tabular-nums",
		);
		await expect(getComputedStyle(warn).color).not.toBe(
			getComputedStyle(info).color,
		);
		await expect(getComputedStyle(error).color).not.toBe(
			getComputedStyle(warn).color,
		);

		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: "All" })).toHaveFocus();
		await userEvent.keyboard("{ArrowRight}{ArrowRight}");
		await userEvent.keyboard(" ");
		await waitFor(() =>
			expect(canvas.getAllByRole("listitem")).toHaveLength(1),
		);
		await expect(canvas.getByRole("listitem")).toHaveAttribute(
			"data-level",
			"warn",
		);

		await userEvent.keyboard("{ArrowLeft}{ArrowLeft} ");
		await waitFor(() =>
			expect(canvas.getAllByRole("listitem")).toHaveLength(LINES.length),
		);
		await userEvent.tab();
		await expect(viewport).toHaveFocus();
		await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
	},
};

export const WithLevels: Story = {
	args: { showLevel: true },
	parameters: { a11y: { test: "todo" } },
	play: async ({ canvas }) => {
		await expect(canvas.getAllByText("warn")).toHaveLength(1);
		await expect(canvas.getAllByText("error")).toHaveLength(1);
		const levels = ["info", "warn", "error"].map(
			(name) => canvas.getAllByText(name)[0] as HTMLElement,
		);
		const widest = Math.max(
			...levels.map((level) => {
				const range = document.createRange();
				range.selectNodeContents(level);
				return range.getBoundingClientRect().width;
			}),
		);
		for (const level of levels) {
			await expect(getComputedStyle(level).fontFamily).toMatch(/^"?Figtree/);
			await expect(level.clientWidth).toBe(36);
			await expect(level.clientWidth).toBeGreaterThanOrEqual(widest);
		}
	},
};

export const InfoOnly: Story = {
	render: () => (
		<LogLines className="w-[750px]">
			<LogLinesList aria-label="Solver log">
				{LINES.slice(0, 3).map((line) => (
					<LogLine key={line.time}>
						<LogLineTime>{line.time}</LogLineTime>
						<LogLineMessage>{line.text}</LogLineMessage>
					</LogLine>
				))}
			</LogLinesList>
		</LogLines>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getAllByRole("listitem")).toHaveLength(3);
		await expect(canvas.getAllByRole("listitem")[0]).toHaveAttribute(
			"data-level",
			"info",
		);
	},
};
