import type { Meta, StoryObj } from "@storybook/react-vite";
import {
	CodeXmlIcon,
	CopyIcon,
	DownloadIcon,
	EllipsisIcon,
	FolderInputIcon,
	GitCompareArrowsIcon,
	PlusIcon,
} from "@transitionzero/ui/icons";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "./dropdown-menu";
import { IconButton } from "./icon-button";

function NetworkMenu({
	onChoose,
	defaultOpen,
}: {
	onChoose: (item: string) => void;
	defaultOpen?: boolean;
}) {
	const item = (Icon: typeof CopyIcon, label: string) => (
		<DropdownMenuItem onClick={() => onChoose(label)}>
			<Icon />
			{label}
		</DropdownMenuItem>
	);
	return (
		<DropdownMenu defaultOpen={defaultOpen}>
			<DropdownMenuTrigger
				render={<IconButton aria-label="More network actions" />}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{item(CopyIcon, "Make a copy…")}
				{item(FolderInputIcon, "Move to project…")}
				{item(GitCompareArrowsIcon, "Compare versions")}
				<DropdownMenuSeparator />
				{item(DownloadIcon, "Export netCDF")}
				{item(DownloadIcon, "Export CSV folder")}
				{item(CodeXmlIcon, "View as Python")}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

const meta = {
	component: NetworkMenu,
	tags: ["draft"],
	args: { onChoose: fn() },
	decorators: (Story) => (
		<div className="flex h-96 justify-end p-6">
			<Story />
		</div>
	),
} satisfies Meta<typeof NetworkMenu>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
	args: { defaultOpen: true },
	play: async () => {
		const menu = await screen.findByRole("menu");
		const item = screen.getByRole("menuitem", { name: "Make a copy…" });

		await expect(menu.offsetWidth).toBe(220);
		await expect(getComputedStyle(menu).borderRadius).toBe("10px");
		await expect(getComputedStyle(menu).padding).toBe("4px");
		await expect(item.offsetHeight).toBe(36);
		await expect(getComputedStyle(item).borderRadius).toBe("8px");
		await expect(getComputedStyle(item).fontSize).toBe("14px");
		await expect(getComputedStyle(item).columnGap).toBe("12px");
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", {
			name: "More network actions",
		});

		await userEvent.tab();
		await userEvent.keyboard("{Enter}");
		const menu = await screen.findByRole("menu");
		await waitFor(() => expect(menu).toBeVisible());
		await waitFor(() =>
			expect(
				screen.getByRole("menuitem", { name: "Make a copy…" }),
			).toHaveFocus(),
		);

		await userEvent.keyboard("{ArrowDown}{Enter}");
		await expect(args.onChoose).toHaveBeenCalledWith("Move to project…");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
	},
};

export const Escape: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", {
			name: "More network actions",
		});

		await userEvent.click(trigger);
		await screen.findByRole("menu");
		await userEvent.keyboard("{Escape}");

		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		await expect(args.onChoose).not.toHaveBeenCalled();
		await waitFor(() => expect(trigger).toHaveFocus());
	},
};

function itemState({
	icon,
	variant,
	disabled,
	highlight,
}: {
	icon?: boolean;
	variant?: "destructive";
	disabled?: boolean;
	highlight?: boolean;
}): Story {
	return {
		render: () => (
			<DropdownMenu defaultOpen>
				<DropdownMenuTrigger render={<IconButton aria-label="Open menu" />}>
					<EllipsisIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem>Neighbour</DropdownMenuItem>
					<DropdownMenuItem variant={variant} disabled={disabled}>
						{icon && <PlusIcon />}
						Menu item
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		),
		play: async () => {
			const item = await screen.findByRole("menuitem", { name: "Menu item" });
			const neighbour = screen.getByRole("menuitem", { name: "Neighbour" });
			if (highlight) await userEvent.hover(item);

			await expect(item.offsetHeight).toBe(36);
			await expect(item.querySelector("svg") !== null).toBe(icon === true);
			await expect(getComputedStyle(item).opacity).toBe("1");
			await waitFor(() =>
				expect(
					getComputedStyle(item).backgroundColor !== "rgba(0, 0, 0, 0)",
				).toBe(highlight === true),
			);
			await expect(
				getComputedStyle(item).color === getComputedStyle(neighbour).color,
			).toBe(!variant && !disabled);
		},
	};
}

export const ItemDefault = itemState({});
export const ItemLeadingIcon = itemState({ icon: true });
export const ItemHover = itemState({ icon: true, highlight: true });
export const ItemDestructive = itemState({
	icon: true,
	variant: "destructive",
});
export const ItemDisabled = itemState({ icon: true, disabled: true });
