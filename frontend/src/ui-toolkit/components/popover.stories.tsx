import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { Button } from "./button";
import { Input } from "./input";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "./popover";

const meta = {
	component: Popover,
	tags: ["draft"],
	render: () => (
		<Popover>
			<PopoverTrigger render={<Button variant="outline" />}>
				Filter rows
			</PopoverTrigger>
			<PopoverContent align="start">
				<PopoverHeader>
					<PopoverTitle>Filter rows</PopoverTitle>
					<PopoverDescription>
						Rows whose name holds the text.
					</PopoverDescription>
				</PopoverHeader>
				<Input aria-label="Name" placeholder="e.g. wind" />
			</PopoverContent>
		</Popover>
	),
} satisfies Meta<typeof Popover>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		const trigger = canvas.getByRole("button", { name: "Filter rows" });

		await userEvent.tab();
		await userEvent.keyboard("{Enter}");
		const popover = await screen.findByRole("dialog");
		await waitFor(() => expect(popover).toBeVisible());
		await waitFor(() =>
			expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus(),
		);

		await userEvent.keyboard("wind");
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
	},
};
