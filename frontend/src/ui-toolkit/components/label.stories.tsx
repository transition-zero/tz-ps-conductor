import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { Input } from "./input";
import { Label } from "./label";

const meta = {
	component: Label,
	tags: ["draft"],
	render: () => (
		<div className="flex w-72 flex-col gap-2">
			<Label htmlFor="carrier">Carrier</Label>
			<Input id="carrier" defaultValue="Onshore wind" />
		</div>
	),
} satisfies Meta<typeof Label>;

export default meta;

export const Default: StoryObj<typeof meta> = {
	play: async ({ canvas }) => {
		await userEvent.click(canvas.getByText("Carrier"));
		await expect(
			canvas.getByRole("textbox", { name: "Carrier" }),
		).toHaveFocus();
	},
};
