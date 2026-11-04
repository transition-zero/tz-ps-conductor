import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { Textarea } from "./textarea";

const meta = {
	component: Textarea,
	tags: ["draft"],
	args: {
		"aria-label": "Description",
		defaultValue: "Iberian peninsula, zonal, 2035.",
	},
	decorators: [
		(Story) => (
			<div className="w-72">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof Textarea>;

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
	args: { defaultValue: undefined, placeholder: "Add a description" },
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
