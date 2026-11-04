import type { Meta, StoryObj } from "@storybook/react-vite";
import { CopyIcon, PencilIcon, Trash2Icon } from "@transitionzero/ui/icons";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "./context-menu";

function RowMenu({ onChoose }: { onChoose: (item: string) => void }) {
	return (
		<ContextMenu>
			<ContextMenuTrigger className="flex h-row w-96 items-center rounded-lg border border-dashed border-border-strong px-4 text-sm">
				North wind · Generator
			</ContextMenuTrigger>
			<ContextMenuContent>
				<ContextMenuItem onClick={() => onChoose("Rename")}>
					<PencilIcon />
					Rename
				</ContextMenuItem>
				<ContextMenuItem onClick={() => onChoose("Duplicate")}>
					<CopyIcon />
					Duplicate
				</ContextMenuItem>
				<ContextMenuSeparator />
				<ContextMenuItem
					variant="destructive"
					onClick={() => onChoose("Delete")}
				>
					<Trash2Icon />
					Delete
				</ContextMenuItem>
			</ContextMenuContent>
		</ContextMenu>
	);
}

const meta = {
	component: RowMenu,
	tags: ["draft"],
	args: { onChoose: fn() },
	decorators: (Story) => (
		<div className="h-96 p-6">
			<Story />
		</div>
	),
} satisfies Meta<typeof RowMenu>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.pointer({
			keys: "[MouseRight]",
			target: canvas.getByText("North wind · Generator"),
		});
		const menu = await screen.findByRole("menu");
		await waitFor(() => expect(menu).toBeVisible());

		await expect(menu.offsetWidth).toBe(220);
		await expect(getComputedStyle(menu).borderRadius).toBe("10px");
		await expect(
			screen.getByRole("menuitem", { name: "Rename" }).offsetHeight,
		).toBe(36);

		await userEvent.keyboard("{ArrowDown}{ArrowDown}");
		await expect(
			screen.getByRole("menuitem", { name: "Duplicate" }),
		).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(args.onChoose).toHaveBeenCalledWith("Duplicate");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	},
};

export const Escape: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.pointer({
			keys: "[MouseRight]",
			target: canvas.getByText("North wind · Generator"),
		});
		await screen.findByRole("menu");
		await userEvent.keyboard("{Escape}");

		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		await expect(args.onChoose).not.toHaveBeenCalled();
	},
};
