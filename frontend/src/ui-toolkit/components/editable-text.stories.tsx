import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent } from "storybook/test";
import { EditableText } from "./editable-text";

const meta = {
	component: EditableText,
	tags: ["draft"],
	args: { label: "Name", value: "GB zonal", onCommit: fn() },
	render: function Render({ onCommit, ...args }) {
		const [value, setValue] = useState(args.value);
		return (
			<h1 className="text-2xl font-medium">
				<EditableText
					{...args}
					value={value}
					onCommit={(next) => {
						onCommit(next);
						setValue(next);
					}}
				/>
			</h1>
		);
	},
} satisfies Meta<typeof EditableText>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(
			canvas.getByRole("button", { name: "Edit name: GB zonal" }),
		).toHaveFocus();
	},
};

export const Editing: Story = {
	play: async ({ canvas }) => {
		await userEvent.click(canvas.getByRole("button"));
		const input = canvas.getByRole("textbox", { name: "Name" });
		await expect(input).toHaveFocus();
		await expect(input).toHaveValue("GB zonal");
	},
};

export const Disabled: Story = {
	args: { disabled: true },
	play: async ({ canvas }) => {
		await expect(getComputedStyle(canvas.getByRole("button")).opacity).toBe(
			"0.6",
		);
	},
};

export const ErrorState: Story = {
	name: "Error",
	args: { "aria-invalid": true },
	play: Editing.play,
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.tab();
		await userEvent.keyboard("{Enter}");
		await userEvent.keyboard("Iberia 2035{Enter}");

		await expect(args.onCommit).toHaveBeenCalledOnce();
		await expect(args.onCommit).toHaveBeenCalledWith("Iberia 2035");
		await expect(canvas.getByRole("button")).toHaveTextContent("Iberia 2035");
		await expect(canvas.getByRole("button")).toHaveFocus();
	},
};

export const Cancel: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.click(canvas.getByRole("button"));
		await userEvent.keyboard("Iberia{Escape}");

		await expect(args.onCommit).not.toHaveBeenCalled();
		await expect(canvas.getByRole("button")).toHaveTextContent("GB zonal");
	},
};

export const CommitOnBlur: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.click(canvas.getByRole("button"));
		await userEvent.keyboard("Aurelia");
		await userEvent.tab();

		await expect(args.onCommit).toHaveBeenCalledWith("Aurelia");
		await expect(canvas.getByRole("button")).not.toHaveFocus();
	},
};

export const Unchanged: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.click(canvas.getByRole("button"));
		await userEvent.keyboard("{Enter}");

		await expect(args.onCommit).not.toHaveBeenCalled();
	},
};
