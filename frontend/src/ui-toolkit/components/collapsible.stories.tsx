import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChevronDownIcon } from "@transitionzero/ui/icons";
import { expect, userEvent, waitFor } from "storybook/test";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "./collapsible";

const meta = {
	component: Collapsible,
	tags: ["draft"],
	args: { defaultOpen: true },
	render: (args) => (
		<Collapsible {...args} className="w-80">
			<CollapsibleTrigger className="flex h-8 w-full items-center justify-between rounded-lg px-1 text-sm font-medium">
				Basics
				<ChevronDownIcon className="size-3.5" />
			</CollapsibleTrigger>
			<CollapsibleContent className="text-sm">
				Bus, carrier and control.
			</CollapsibleContent>
		</Collapsible>
	),
} satisfies Meta<typeof Collapsible>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		const trigger = canvas.getByRole("button", { name: "Basics" });

		await userEvent.tab();
		await expect(trigger).toHaveFocus();
		await expect(trigger).toHaveAttribute("aria-expanded", "true");

		await userEvent.keyboard("{Enter}");
		await expect(trigger).toHaveAttribute("aria-expanded", "false");
		await waitFor(() =>
			expect(canvas.queryByText("Bus, carrier and control.")).toBeNull(),
		);

		await userEvent.keyboard(" ");
		await expect(trigger).toHaveAttribute("aria-expanded", "true");
		await expect(canvas.getByText("Bus, carrier and control.")).toBeVisible();
	},
};
