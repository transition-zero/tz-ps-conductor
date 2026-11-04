import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { Button } from "./button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

const meta = {
	component: Tooltip,
	tags: ["draft"],
	render: () => (
		<Tooltip>
			<TooltipTrigger render={<Button variant="outline" />}>
				Solve
			</TooltipTrigger>
			<TooltipContent>Solve the network with HiGHS.</TooltipContent>
		</Tooltip>
	),
} satisfies Meta<typeof Tooltip>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: "Solve" })).toHaveFocus();
		const tooltip = await screen.findByText("Solve the network with HiGHS.");
		await waitFor(() => expect(tooltip).toBeVisible());

		await userEvent.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByText("Solve the network with HiGHS.")).toBeNull(),
		);
	},
};
