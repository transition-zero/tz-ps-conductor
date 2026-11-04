import type { Meta, StoryObj } from "@storybook/react-vite";
import { AtSignIcon } from "lucide-react";
import { expect, userEvent } from "storybook/test";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group";

type Args = { disabled?: boolean; invalid?: boolean };

const meta = {
	tags: ["draft"],
	render: ({ disabled, invalid }: Args) => (
		<InputGroup className="w-72" data-disabled={disabled ? "true" : undefined}>
			<InputGroupInput
				aria-label="Handle"
				defaultValue="iberia"
				disabled={disabled}
				aria-invalid={invalid || undefined}
			/>
			<InputGroupAddon>
				<AtSignIcon />
			</InputGroupAddon>
		</InputGroup>
	),
} satisfies Meta<Args>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("textbox")).toHaveFocus();
	},
};

export const Disabled: Story = { args: { disabled: true } };

export const ErrorState: Story = { name: "Error", args: { invalid: true } };

export const Height: Story = {
	play: async ({ canvas }) => {
		await expect(
			canvas
				.getByRole("textbox")
				.closest("[data-slot=input-group]")
				?.getBoundingClientRect().height,
		).toBe(40);
	},
};
