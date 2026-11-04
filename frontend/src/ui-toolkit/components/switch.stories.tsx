import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { Field, FieldLabel } from "./field";
import { Switch } from "./switch";

type Args = React.ComponentProps<typeof Switch>;

const meta = {
	component: Switch,
	tags: ["draft"],
	render: (args: Args) => (
		<Field orientation="horizontal" className="w-72">
			<FieldLabel htmlFor="names">Pass names to solver</FieldLabel>
			<Switch id="names" {...args} />
		</Field>
	),
} satisfies Meta<typeof Switch>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Checked: Story = {
	args: { defaultChecked: true },
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("switch")).backgroundColor,
		).toBe(resolvedColour("--brand"));
	},
};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("switch")).toHaveFocus();
	},
};

export const Disabled: Story = {
	args: { disabled: true },
	play: async ({ canvas }) => {
		await expect(getComputedStyle(canvas.getByRole("switch")).opacity).toBe(
			"0.6",
		);
	},
};

export const ErrorState: Story = {
	name: "Error",
	args: { "aria-invalid": true },
};

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		const toggle = canvas.getByRole("switch", { name: "Pass names to solver" });

		await userEvent.tab();
		await userEvent.keyboard(" ");
		await expect(toggle).toBeChecked();
		await userEvent.keyboard("{Enter}");
		await expect(toggle).not.toBeChecked();
	},
};
