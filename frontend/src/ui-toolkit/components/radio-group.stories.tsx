import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { Field, FieldLabel, FieldLegend, FieldSet } from "./field";
import { RadioGroup, RadioGroupItem } from "./radio-group";

const RESOLUTIONS = ["Hourly", "Daily", "Monthly"];

type Args = { disabled?: boolean; invalid?: boolean };

const meta = {
	tags: ["draft"],
	render: ({ disabled, invalid }: Args) => (
		<FieldSet>
			<FieldLegend variant="label">Step</FieldLegend>
			<RadioGroup defaultValue="Hourly" disabled={disabled}>
				{RESOLUTIONS.map((resolution) => (
					<Field key={resolution} orientation="horizontal">
						<RadioGroupItem
							id={resolution}
							value={resolution}
							aria-invalid={invalid || undefined}
						/>
						<FieldLabel htmlFor={resolution}>{resolution}</FieldLabel>
					</Field>
				))}
			</RadioGroup>
		</FieldSet>
	),
} satisfies Meta<Args>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("radio", { name: "Hourly" })).toHaveFocus();
	},
};

export const Disabled: Story = { args: { disabled: true } };

export const ErrorState: Story = { name: "Error", args: { invalid: true } };

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await userEvent.keyboard("{ArrowDown}");
		const daily = canvas.getByRole("radio", { name: "Daily" });
		await expect(daily).toHaveFocus();
		await expect(daily).toBeChecked();

		await userEvent.keyboard("{ArrowUp}");
		await expect(canvas.getByRole("radio", { name: "Hourly" })).toBeChecked();
	},
};
