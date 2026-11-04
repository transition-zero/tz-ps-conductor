import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "./card";
import { StatusDot } from "./status-dot";

const meta = {
	component: Card,
	tags: ["draft"],
	decorators: (Story) => (
		<div className="w-[400px] bg-background p-6">
			<Story />
		</div>
	),
} satisfies Meta<typeof Card>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Project: Story = {
	render: () => (
		<Card>
			<CardHeader>
				<CardTitle>GB zonal</CardTitle>
			</CardHeader>
			<CardFooter>4 networks · Updated just now</CardFooter>
		</Card>
	),
	play: async ({ canvas }) => {
		const title = canvas.getByText("GB zonal");
		const card = title.closest("[data-slot=card]") as HTMLElement;
		const style = getComputedStyle(card);

		await expect(style.borderRadius).toBe("14px");
		await expect(style.paddingTop).toBe("16px");
		await expect(style.boxShadow).toBe("none");
		await expect(card.offsetHeight).toBe(116);
		await expect(getComputedStyle(title).fontSize).toBe("16px");
		await expect(
			getComputedStyle(canvas.getByText(/4 networks/)).fontSize,
		).toBe("14px");
	},
};

export const Run: Story = {
	render: () => (
		<Card size="sm">
			<CardHeader>
				<CardTitle>High wind 2030</CardTitle>
			</CardHeader>
			<CardContent className="flex-row items-center justify-between">
				<span className="flex items-center gap-1.5 text-foreground-secondary">
					<StatusDot tone="warning" />
					Running
				</span>
				<span className="text-[13px]">just now</span>
			</CardContent>
		</Card>
	),
	play: async ({ canvas }) => {
		const title = canvas.getByText("High wind 2030");
		const card = title.closest("[data-slot=card]") as HTMLElement;

		await expect(getComputedStyle(card).paddingTop).toBe("16px");
		await expect(card.offsetHeight).toBe(92);
		await expect(getComputedStyle(title).fontSize).toBe("14px");
	},
};
