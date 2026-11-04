import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { Checkbox } from "./checkbox";
import { Field, FieldLabel } from "./field";

type Args = React.ComponentProps<typeof Checkbox>;

const meta = {
	component: Checkbox,
	tags: ["draft"],
	render: (args: Args) => (
		<Field orientation="horizontal">
			<Checkbox id="active" {...args} />
			<FieldLabel htmlFor="active">Active</FieldLabel>
		</Field>
	),
} satisfies Meta<typeof Checkbox>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Unchecked: Story = {
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("checkbox")).borderColor,
		).toBe(resolvedColour("--border-strong"));
	},
};

export const Checked: Story = { args: { defaultChecked: true } };

export const Mixed: Story = {
	args: { indeterminate: true },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("checkbox")).toHaveAttribute(
			"aria-checked",
			"mixed",
		);
		await expect(
			canvas
				.getByRole("checkbox")
				.querySelector("[data-slot=checkbox-indicator] svg"),
		).toHaveClass("lucide-minus");
	},
};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("checkbox")).toHaveFocus();
	},
};

export const Disabled: Story = {
	args: { disabled: true, defaultChecked: true },
	play: async ({ canvas }) => {
		await expect(getComputedStyle(canvas.getByRole("checkbox")).opacity).toBe(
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
		const box = canvas.getByRole("checkbox", { name: "Active" });

		await userEvent.tab();
		await userEvent.keyboard(" ");
		await expect(box).toBeChecked();
		await userEvent.keyboard(" ");
		await expect(box).not.toBeChecked();
	},
};

const ROWS = ["Bus 1", "Bus 2"];

function AllRows() {
	const [chosen, setChosen] = useState(["Bus 1"]);
	return (
		<div className="flex flex-col gap-3">
			<Field orientation="horizontal">
				<Checkbox
					id="all"
					checked={chosen.length === ROWS.length}
					indeterminate={chosen.length > 0 && chosen.length < ROWS.length}
					onCheckedChange={(checked) => setChosen(checked ? ROWS : [])}
				/>
				<FieldLabel htmlFor="all">All buses</FieldLabel>
			</Field>
			{ROWS.map((row) => (
				<Field key={row} orientation="horizontal">
					<Checkbox
						id={row.replace(" ", "-")}
						checked={chosen.includes(row)}
						onCheckedChange={(checked) =>
							setChosen(
								checked ? [...chosen, row] : chosen.filter((r) => r !== row),
							)
						}
					/>
					<FieldLabel htmlFor={row.replace(" ", "-")}>{row}</FieldLabel>
				</Field>
			))}
		</div>
	);
}

export const MixedRows: Story = {
	render: () => <AllRows />,
	play: async ({ canvas }) => {
		const all = canvas.getByRole("checkbox", { name: "All buses" });
		await expect(all).toHaveAttribute("aria-checked", "mixed");

		await userEvent.tab();
		await userEvent.keyboard(" ");
		await expect(all).toBeChecked();
		await expect(canvas.getByRole("checkbox", { name: "Bus 2" })).toBeChecked();
	},
};
