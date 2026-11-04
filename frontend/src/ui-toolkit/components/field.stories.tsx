import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import {
	Field,
	FieldAlias,
	FieldDescription,
	FieldError,
	FieldInfo,
	FieldLabel,
} from "./field";
import { Input } from "./input";

const meta = {
	component: Field,
	tags: ["draft"],
	decorators: [
		(Story) => (
			<div className="w-80 bg-card p-6">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof Field>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	render: () => (
		<Field>
			<FieldLabel htmlFor="build-year">Build year</FieldLabel>
			<Input id="build-year" defaultValue="2030" />
			<FieldDescription>The year the asset comes online.</FieldDescription>
		</Field>
	),
	play: async ({ canvas }) => {
		const input = canvas.getByRole("textbox", { name: "Build year" });
		const label = canvas.getByText("Build year");

		const box = input.getBoundingClientRect();
		const notch = label.getBoundingClientRect();
		await expect(notch.top).toBeLessThan(box.top);
		await expect(notch.bottom).toBeGreaterThan(box.top);
	},
};

export const Placeholder: Story = {
	render: () => (
		<Field>
			<FieldLabel htmlFor="name">Name</FieldLabel>
			<Input id="name" placeholder="Name your network" />
		</Field>
	),
};

export const Focus: Story = {
	render: Default.render,
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(
			canvas.getByRole("textbox", { name: "Build year" }),
		).toHaveFocus();
	},
};

export const Disabled: Story = {
	render: () => (
		<Field data-disabled="true">
			<FieldLabel htmlFor="lifetime">Lifetime</FieldLabel>
			<Input id="lifetime" defaultValue="25" disabled />
			<FieldDescription>In years.</FieldDescription>
		</Field>
	),
	play: async ({ canvas }) => {
		await expect(getComputedStyle(canvas.getByText("Lifetime")).opacity).toBe(
			"0.6",
		);
	},
};

export const ErrorState: Story = {
	name: "Error",
	render: () => (
		<Field data-invalid="true">
			<FieldLabel htmlFor="weight">Clustering weight</FieldLabel>
			<Input id="weight" defaultValue="-1" aria-invalid="true" />
			<FieldError>Something's wrong with this value.</FieldError>
		</Field>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("alert")).toHaveTextContent(
			"Something's wrong with this value.",
		);
	},
};

export const RequiredWithAlias: Story = {
	render: () => (
		<Field>
			<FieldLabel htmlFor="p-nom" required>
				Capacity
			</FieldLabel>
			<Input id="p-nom" defaultValue="1200" required />
			<FieldAlias>
				p_nom
				<FieldInfo>The nominal power, in MW.</FieldInfo>
			</FieldAlias>
		</Field>
	),
	play: async ({ canvas }) => {
		const input = canvas.getByRole("textbox", { name: "Capacity" });
		await expect(input).toBeRequired();
		await expect(canvas.getByText("*")).toHaveAttribute("aria-hidden", "true");
		const alias = canvas.getByText("p_nom").getBoundingClientRect();
		const box = input.getBoundingClientRect();
		await expect(alias.left).toBeGreaterThan(box.left + box.width / 2);
		await expect(alias.top).toBeLessThan(box.top);

		await userEvent.tab();
		await expect(input).toHaveFocus();
		await userEvent.tab();
		await expect(
			canvas.getByRole("button", { name: "The nominal power, in MW." }),
		).toHaveFocus();
		const tooltip = await screen.findByText("The nominal power, in MW.", {
			selector: "[data-slot=tooltip-content]",
		});
		await waitFor(() => expect(tooltip).toBeVisible());
	},
};

function NameField() {
	const [name, setName] = useState("Iberia 2035");
	const error = name.trim() === "" ? "Give the network a name." : undefined;
	return (
		<Field data-invalid={error ? "true" : undefined}>
			<FieldLabel htmlFor="network-name">Name</FieldLabel>
			<Input
				id="network-name"
				value={name}
				onChange={(event) => setName(event.target.value)}
				aria-invalid={error ? "true" : undefined}
			/>
			{error ? (
				<FieldError>{error}</FieldError>
			) : (
				<FieldDescription>Shown in the rail.</FieldDescription>
			)}
		</Field>
	);
}

export const BoundToState: Story = {
	render: () => <NameField />,
	play: async ({ canvas }) => {
		const input = canvas.getByRole("textbox", { name: "Name" });

		await userEvent.clear(input);
		await expect(input).toHaveAttribute("aria-invalid", "true");
		await expect(canvas.getByRole("alert")).toHaveTextContent(
			"Give the network a name.",
		);

		await userEvent.type(input, "Iberia");
		await expect(input).toHaveValue("Iberia");
		await expect(canvas.queryByRole("alert")).toBeNull();
	},
};
