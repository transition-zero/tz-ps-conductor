import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { NumberField } from "./number-field";

const meta = {
	component: NumberField,
	tags: ["draft"],
	args: {
		"aria-label": "Capacity",
		defaultValue: 1200,
		unit: "MW",
		onValueChange: fn(),
	},
	decorators: [
		(Story) => (
			<div className="w-72">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof NumberField>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas, canvasElement }) => {
		await expect(canvas.getByRole("textbox", { name: "Capacity" })).toHaveValue(
			"1,200",
		);
		await expect(canvas.getByText("MW")).toBeVisible();
		const group = canvasElement.querySelector("[data-slot=number-field-group]");
		await expect(group && getComputedStyle(group).borderColor).toBe(
			resolvedColour("--border-strong"),
		);
	},
};

export const UnitAnnounced: Story = {
	args: { "aria-describedby": "capacity-help" },
	render: (args) => (
		<>
			<NumberField {...args} />
			<p id="capacity-help">Nameplate.</p>
		</>
	),
	play: async ({ canvas }) => {
		await expect(
			canvas.getByRole("textbox", { name: "Capacity" }),
		).toHaveAccessibleDescription("Nameplate. MW");
	},
};

export const Placeholder: Story = {
	args: { defaultValue: undefined, placeholder: "Build year", unit: "year" },
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("textbox"), "::placeholder").color,
		).toBe(resolvedColour("--foreground-faint"));
		await expect(canvas.getByRole("textbox")).toHaveAccessibleDescription(
			"year",
		);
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
	play: async ({ canvasElement }) => {
		const group = canvasElement.querySelector("[data-slot=number-field-group]");
		await expect(group && getComputedStyle(group).opacity).toBe("0.6");
	},
};

export const ErrorState: Story = {
	name: "Error",
	args: { "aria-invalid": true },
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const input = canvas.getByRole("textbox", { name: "Capacity" });

		await userEvent.tab();
		await userEvent.keyboard("{ArrowUp}");
		await expect(input).toHaveValue("1,201");
		await userEvent.keyboard("{ArrowDown}{ArrowDown}");
		await expect(input).toHaveValue("1,199");
		await expect(args.onValueChange).toHaveBeenLastCalledWith(
			1199,
			expect.anything(),
		);
	},
};

export const Sizes: Story = {
	render: () => (
		<div className="flex flex-col gap-4">
			<NumberField aria-label="Medium" defaultValue={1} unit="MW" />
			<NumberField aria-label="Small" defaultValue={1} unit="MW" size="sm" />
		</div>
	),
	play: async ({ canvas }) => {
		const height = (name: string) =>
			canvas
				.getByRole("textbox", { name })
				.closest("[data-slot=number-field-group]")
				?.getBoundingClientRect().height;
		await expect(height("Medium")).toBe(40);
		await expect(height("Small")).toBe(26);
	},
};
