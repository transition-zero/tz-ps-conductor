import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";

const meta = {
	component: HoverCard,
	tags: ["draft"],
	render: () => (
		<HoverCard>
			<HoverCardTrigger href="#gb-zonal" className="text-link">
				GB zonal · 2019
			</HoverCardTrigger>
			<HoverCardContent>
				<p className="font-medium">GB zonal · 2019</p>
				<p className="text-muted-foreground">20 buses · 31 links · 24 hourly</p>
			</HoverCardContent>
		</HoverCard>
	),
} satisfies Meta<typeof HoverCard>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		const trigger = canvas.getByRole("link", { name: "GB zonal · 2019" });

		await userEvent.tab();
		await expect(trigger).toHaveFocus();
		const card = await screen.findByText("20 buses · 31 links · 24 hourly");
		await waitFor(() => expect(card).toBeVisible());

		await userEvent.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByText("20 buses · 31 links · 24 hourly")).toBeNull(),
		);
		await expect(trigger).toHaveFocus();
	},
};

export const Hover: Story = {
	play: async ({ canvas }) => {
		const trigger = canvas.getByRole("link", { name: "GB zonal · 2019" });

		await userEvent.hover(trigger);
		const card = await screen.findByText("20 buses · 31 links · 24 hourly");
		await waitFor(() => expect(card).toBeVisible());

		await userEvent.unhover(trigger);
		await waitFor(() =>
			expect(screen.queryByText("20 buses · 31 links · 24 hourly")).toBeNull(),
		);
	},
};
