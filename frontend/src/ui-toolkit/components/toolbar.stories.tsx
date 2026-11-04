import type { Meta, StoryObj } from "@storybook/react-vite";
import { LocateFixedIcon, MinusIcon, PlusIcon } from "@transitionzero/ui/icons";
import { expect, fn, userEvent } from "storybook/test";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "./toolbar";

function Zoom({
	onZoom,
	orientation,
}: {
	onZoom: (step: string) => void;
	orientation?: "horizontal" | "vertical";
}) {
	return (
		<Toolbar aria-label="Zoom" orientation={orientation}>
			<ToolbarButton aria-label="Zoom in" onClick={() => onZoom("in")}>
				<PlusIcon />
			</ToolbarButton>
			<ToolbarButton aria-label="Zoom out" onClick={() => onZoom("out")}>
				<MinusIcon />
			</ToolbarButton>
			<ToolbarSeparator />
			<ToolbarButton aria-label="Fit to view" onClick={() => onZoom("fit")}>
				<LocateFixedIcon />
			</ToolbarButton>
		</Toolbar>
	);
}

const meta = {
	component: Zoom,
	tags: ["draft"],
	args: { onZoom: fn(), orientation: "vertical" },
	decorators: (Story) => (
		<div className="bg-background p-6">
			<Story />
		</div>
	),
} satisfies Meta<typeof Zoom>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Vertical: Story = {
	play: async ({ canvas }) => {
		const toolbar = canvas.getByRole("toolbar", { name: "Zoom" });
		const button = canvas.getByRole("button", { name: "Zoom in" });

		await expect(toolbar).toHaveAttribute("aria-orientation", "vertical");
		await expect(toolbar.offsetWidth).toBe(42);
		await expect(getComputedStyle(toolbar).borderRadius).toBe("12px");
		await expect(getComputedStyle(toolbar).padding).toBe("4px");
		await expect(getComputedStyle(toolbar).boxShadow).not.toBe("none");
		await expect(button.offsetHeight).toBe(32);
		await expect(
			button.querySelector("svg")?.getBoundingClientRect().width,
		).toBe(15);
	},
};

export const Horizontal: Story = {
	args: { orientation: "horizontal" },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("toolbar").offsetHeight).toBe(42);
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: "Zoom in" })).toHaveFocus();

		await userEvent.keyboard("{ArrowDown}");
		await expect(
			canvas.getByRole("button", { name: "Zoom out" }),
		).toHaveFocus();
		await userEvent.keyboard("{ArrowDown}");
		await expect(
			canvas.getByRole("button", { name: "Fit to view" }),
		).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(args.onZoom).toHaveBeenCalledWith("fit");

		await userEvent.tab();
		await expect(document.activeElement?.closest("[role=toolbar]")).toBeNull();
	},
};
