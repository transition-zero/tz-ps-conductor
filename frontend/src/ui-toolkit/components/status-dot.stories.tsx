import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { StatusDot } from "./status-dot";

const meta = {
	component: StatusDot,
	tags: ["draft"],
} satisfies Meta<typeof StatusDot>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Tones: Story = {
	render: () => (
		<div className="flex items-center gap-4">
			{(["neutral", "success", "warning", "destructive", "idle"] as const).map(
				(tone) => (
					<StatusDot key={tone} tone={tone} />
				),
			)}
		</div>
	),
	play: async ({ canvasElement }) => {
		const dots = canvasElement.querySelectorAll("[data-slot=status-dot]");

		await expect(dots).toHaveLength(5);
		for (const dot of dots) {
			await expect(dot.getBoundingClientRect().width).toBe(7);
			await expect(dot).toHaveAttribute("aria-hidden", "true");
		}
	},
};

export const Labelled: Story = {
	args: { tone: "success", "aria-label": "Succeeded" },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("img", { name: "Succeeded" })).toBeVisible();
	},
};
