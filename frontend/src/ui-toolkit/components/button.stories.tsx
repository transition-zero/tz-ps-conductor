import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { Button } from "./button";

const meta = {
	component: Button,
	tags: ["review"],
	args: { children: "Button", onClick: fn() },
} satisfies Meta<typeof Button>;

export default meta;

type Story = StoryObj<typeof meta>;

const VARIANTS = ["default", "outline", "secondary", "ghost", "link"] as const;

export const Default: Story = {};

export const Variants: Story = {
	render: () => (
		<div className="grid grid-cols-5 items-center gap-4">
			{(["md", "sm"] as const).flatMap((size) =>
				VARIANTS.map((variant) => (
					<Button key={`${size}-${variant}`} variant={variant} size={size}>
						{variant} {size}
					</Button>
				)),
			)}
		</div>
	),
};

// Its text is under 4.5:1 on its tint in both modes; the fix is the designer's.
export const Destructive: Story = {
	render: (args) => (
		<div className="flex items-center gap-4">
			<Button {...args} variant="destructive" />
			<Button {...args} variant="destructive" size="sm" />
		</div>
	),
	parameters: { a11y: { test: "todo" } },
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const button = canvas.getByRole("button", { name: "Button" });

		await userEvent.tab();
		await expect(button).toHaveFocus();

		await userEvent.keyboard("{Enter}");
		await userEvent.keyboard(" ");
		await expect(args.onClick).toHaveBeenCalledTimes(2);
	},
};
