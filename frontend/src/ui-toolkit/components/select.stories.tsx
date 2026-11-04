import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { Field, FieldError, FieldLabel } from "./field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "./select";

const CARRIERS = [
	{ label: "Onshore wind", value: "onwind" },
	{ label: "Solar", value: "solar" },
	{ label: "Gas", value: "gas" },
];

type Args = {
	disabled?: boolean;
	invalid?: boolean;
	size?: "sm" | "md";
	defaultValue?: string | null;
};

const meta = {
	tags: ["draft"],
	args: { defaultValue: "onwind" },
	render: ({ disabled, invalid, size, defaultValue }: Args) => (
		<div className="w-72 bg-card p-6">
			<Field
				data-disabled={disabled ? "true" : undefined}
				data-invalid={invalid ? "true" : undefined}
			>
				<FieldLabel htmlFor="carrier">Carrier</FieldLabel>
				<Select
					items={CARRIERS}
					defaultValue={defaultValue}
					disabled={disabled}
				>
					<SelectTrigger
						id="carrier"
						size={size}
						aria-invalid={invalid || undefined}
					>
						<SelectValue placeholder="Choose a carrier" />
					</SelectTrigger>
					<SelectContent>
						{CARRIERS.map((carrier) => (
							<SelectItem key={carrier.value} value={carrier.value}>
								{carrier.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{invalid && <FieldError>Choose a carrier.</FieldError>}
			</Field>
		</div>
	),
} satisfies Meta<Args>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		await expect(
			canvas.getByRole("combobox", { name: "Carrier" }),
		).toHaveTextContent("Onshore wind");
		await expect(
			getComputedStyle(canvas.getByRole("combobox", { name: "Carrier" }))
				.borderColor,
		).toBe(resolvedColour("--border-strong"));
	},
};

export const Placeholder: Story = {
	args: { defaultValue: null },
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("combobox", { name: "Carrier" })).color,
		).toBe(resolvedColour("--foreground-faint"));
	},
};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("combobox")).toHaveFocus();
	},
};

export const Disabled: Story = {
	args: { disabled: true },
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("combobox", { name: "Carrier" }))
				.opacity,
		).toBe("0.6");
	},
};

export const ErrorState: Story = {
	name: "Error",
	args: { invalid: true, defaultValue: null },
};

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		const trigger = canvas.getByRole("combobox", { name: "Carrier" });

		await userEvent.tab();
		await userEvent.keyboard("{ArrowDown}");
		const listbox = await screen.findByRole("listbox");
		await waitFor(() => expect(listbox).toBeVisible());

		await userEvent.keyboard("{ArrowDown}{Enter}");
		await waitFor(() => expect(trigger).toHaveTextContent("Solar"));
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	},
};

export const Sizes: Story = {
	render: () => (
		<div className="flex w-72 flex-col gap-4">
			{(["md", "sm"] as const).map((size) => (
				<Select key={size} items={CARRIERS} defaultValue="gas">
					<SelectTrigger aria-label={size} size={size} className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{CARRIERS.map((carrier) => (
							<SelectItem key={carrier.value} value={carrier.value}>
								{carrier.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			))}
		</div>
	),
	play: async ({ canvas }) => {
		await expect(
			canvas.getByRole("combobox", { name: "md" }).offsetHeight,
		).toBe(40);
		await expect(
			canvas.getByRole("combobox", { name: "sm" }).offsetHeight,
		).toBe(26);
	},
};
