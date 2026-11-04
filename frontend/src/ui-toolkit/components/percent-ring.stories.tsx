import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { PercentRing } from "./percent-ring";

const meta = {
	component: PercentRing,
	tags: ["draft"],
	args: { value: 45 },
} satisfies Meta<typeof PercentRing>;

export default meta;

type Story = StoryObj<typeof meta>;

function arcOf(canvasElement: HTMLElement) {
	const arc = canvasElement.querySelector("[data-slot=percent-ring-arc]");
	const [filled = 0, total = 1] = (arc?.getAttribute("stroke-dasharray") ?? "")
		.split(" ")
		.map(Number);
	return filled / total;
}

export const Default: Story = {
	play: async ({ canvas, canvasElement }) => {
		await expect(canvas.getByText("45%")).toBeVisible();
		await expect(arcOf(canvasElement)).toBeCloseTo(0.45);
	},
};

export const Clamped: Story = {
	render: () => (
		<div className="flex gap-6">
			<PercentRing value={-5} />
			<PercentRing value={130} />
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByText("0%")).toBeVisible();
		await expect(canvas.getByText("100%")).toBeVisible();
	},
};
