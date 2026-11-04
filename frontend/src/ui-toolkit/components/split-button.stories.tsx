import type { Meta, StoryObj } from "@storybook/react-vite";
import { PlusIcon } from "@transitionzero/ui/icons";
import { expect, fn, userEvent } from "storybook/test";
import { Button } from "./button";
import { SplitButton, SplitButtonTrigger } from "./split-button";

function NewNetwork({
	onAction,
	onMore,
}: {
	onAction: () => void;
	onMore: () => void;
}) {
	return (
		<SplitButton>
			<Button onClick={onAction}>
				<PlusIcon data-icon="inline-start" />
				New network
			</Button>
			<SplitButtonTrigger
				aria-label="More ways to make a network"
				onClick={onMore}
			/>
		</SplitButton>
	);
}

const meta = {
	component: NewNetwork,
	tags: ["draft"],
	args: { onAction: fn(), onMore: fn() },
} satisfies Meta<typeof NewNetwork>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const action = canvas.getByRole("button", { name: "New network" });
		const more = canvas.getByRole("button", {
			name: "More ways to make a network",
		});

		await userEvent.tab();
		await expect(action).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(args.onAction).toHaveBeenCalledOnce();

		await userEvent.tab();
		await expect(more).toHaveFocus();
		await userEvent.keyboard(" ");
		await expect(args.onMore).toHaveBeenCalledOnce();
		await expect(args.onAction).toHaveBeenCalledOnce();

		await expect(canvas.getByRole("group")).toContainElement(more);
	},
};
