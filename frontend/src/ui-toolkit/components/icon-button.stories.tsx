import type { Meta, StoryObj } from "@storybook/react-vite";
import { EllipsisIcon } from "@transitionzero/ui/icons";
import { expect, fn, userEvent } from "storybook/test";
import { IconButton } from "./icon-button";

const meta = {
	component: IconButton,
	tags: ["draft"],
	args: {
		"aria-label": "More actions",
		children: <EllipsisIcon />,
		onClick: fn(),
	},
} satisfies Meta<typeof IconButton>;

export default meta;

type Story = StoryObj<typeof meta>;

function sized(size: "sm" | "md", px: number): Story {
	return {
		args: { size },
		play: async ({ args, canvas }) => {
			const button = canvas.getByRole("button", { name: "More actions" });

			await expect(button.getBoundingClientRect().width).toBe(px);
			await expect(button.getBoundingClientRect().height).toBe(px);

			await userEvent.tab();
			await userEvent.keyboard("{Enter}");
			await expect(args.onClick).toHaveBeenCalledOnce();
		},
	};
}

export const Sm = sized("sm", 26);
export const Md = sized("md", 30);
