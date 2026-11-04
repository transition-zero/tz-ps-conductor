import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { Input } from "./input";

const meta = {
	component: Input,
	tags: ["draft"],
	args: { "aria-label": "Value", defaultValue: "Value" },
	decorators: [
		(Story) => (
			<div className="w-72">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof Input>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("textbox")).borderColor,
		).toBe(resolvedColour("--border-strong"));
	},
};

export const Placeholder: Story = {
	args: { defaultValue: undefined, placeholder: "Search, e.g. p_nom_max" },
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("textbox"), "::placeholder").color,
		).toBe(resolvedColour("--foreground-faint"));
	},
};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("textbox")).toHaveFocus();
	},
};

export const Disabled: Story = {
	args: { disabled: true },
	play: async ({ canvas }) => {
		await expect(getComputedStyle(canvas.getByRole("textbox")).opacity).toBe(
			"0.6",
		);
	},
};

export const ErrorState: Story = {
	name: "Error",
	args: { "aria-invalid": true },
};

export const Sizes: Story = {
	render: () => (
		<div className="flex flex-col gap-4">
			<Input aria-label="Medium" defaultValue="md" />
			<Input aria-label="Small" defaultValue="sm" size="sm" />
		</div>
	),
	play: async ({ canvas }) => {
		await expect(
			canvas.getByRole("textbox", { name: "Medium" }).offsetHeight,
		).toBe(40);
		await expect(
			canvas.getByRole("textbox", { name: "Small" }).offsetHeight,
		).toBe(26);
	},
};
