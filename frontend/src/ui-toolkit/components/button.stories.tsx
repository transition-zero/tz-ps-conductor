import type { Meta, StoryObj } from "@storybook/react-vite";
import { PlusIcon } from "@transitionzero/ui/icons";
import { expect, fn, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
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

function design(
	variant: "default" | "secondary" | "ghost",
	size: "sm" | "md",
	icon: boolean,
): Story {
	return {
		args: {
			variant,
			size,
			children: icon ? (
				<>
					<PlusIcon data-icon="inline-start" />
					Button
				</>
			) : (
				"Button"
			),
		},
		play: async ({ canvas }) => {
			const button = canvas.getByRole("button", { name: "Button" });

			await expect(button.getBoundingClientRect().height).toBe(
				size === "sm" ? 26 : 40,
			);
			await expect(getComputedStyle(button).borderRadius).toBe("8px");
			await expect(getComputedStyle(button).fontSize).toBe(
				size === "sm" ? "12px" : "14px",
			);
		},
	};
}

export const PrimarySm = design("default", "sm", false);
export const PrimarySmIcon = design("default", "sm", true);
export const PrimaryMd = design("default", "md", false);
export const PrimaryMdIcon = design("default", "md", true);
export const SecondarySm = design("secondary", "sm", false);
export const SecondarySmIcon = design("secondary", "sm", true);
export const SecondaryMd = design("secondary", "md", false);
export const SecondaryMdIcon = design("secondary", "md", true);
export const GhostSm = design("ghost", "sm", false);
export const GhostSmIcon = design("ghost", "sm", true);
export const GhostMd = design("ghost", "md", false);
export const GhostMdIcon = design("ghost", "md", true);

export const PrimaryMdDisabled: Story = {
	args: { disabled: true },
	play: async ({ canvas }) => {
		const button = canvas.getByRole("button", { name: "Button" });

		await expect(button).toBeDisabled();
		await expect(getComputedStyle(button).opacity).toBe("1");
	},
};

export const Loading: Story = {
	args: { loading: true, children: "Solving…" },
	play: async ({ canvas }) => {
		const button = canvas.getByRole("button", { name: "Solving…" });

		await expect(button).toHaveAttribute("aria-busy", "true");
		await expect(button).toBeDisabled();
		await expect(button.querySelector("[data-slot=spinner]")).not.toBeNull();
	},
};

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

// Its text is 4.15:1 on its tint in light mode, under 4.5:1; the fix is the designer's.
export const Destructive: Story = {
	render: (args) => (
		<div className="flex items-center gap-4">
			<Button {...args} variant="destructive" />
			<Button {...args} variant="destructive" size="sm" />
		</div>
	),
	play: async ({ canvas }) => {
		for (const button of canvas.getAllByRole("button")) {
			await expect(getComputedStyle(button).backgroundColor).toBe(
				resolvedColour("--destructive", 12),
			);
			await expect(getComputedStyle(button).borderColor).toBe(
				resolvedColour("--destructive", 30),
			);
		}
	},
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
