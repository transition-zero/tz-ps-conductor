import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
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

export const Default: Story = {};

export const Placeholder: Story = {
	args: { defaultValue: undefined, placeholder: "Add a description" },
};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("textbox")).toHaveFocus();
	},
};

export const Disabled: Story = { args: { disabled: true } };

export const ErrorState: Story = {
	name: "Error",
	args: { "aria-invalid": true },
};
