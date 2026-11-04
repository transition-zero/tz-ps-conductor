import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { SearchInput } from "./search-input";

const meta = {
	component: SearchInput,
	tags: ["draft"],
	args: { "aria-label": "Search", placeholder: "Search, e.g. p_nom_max" },
	decorators: [
		(Story) => (
			<div className="w-72">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof SearchInput>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const input = canvas.getByRole("searchbox", { name: "Search" });
		const group = input.closest("[data-slot=input-group]");
		await expect(group && getComputedStyle(group).borderColor).toBe(
			resolvedColour("--border-strong"),
		);
		await expect(getComputedStyle(input, "::placeholder").color).toBe(
			resolvedColour("--foreground-faint"),
		);
	},
};

export const Filled: Story = { args: { defaultValue: "p_nom" } };

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(
			canvas.getByRole("searchbox", { name: "Search" }),
		).toHaveFocus();
	},
};

export const Disabled: Story = {
	args: { disabled: true },
	play: async ({ canvas }) => {
		await expect(
			getComputedStyle(canvas.getByRole("searchbox", { name: "Search" }))
				.opacity,
		).toBe("0.6");
	},
};

export const ErrorState: Story = {
	name: "Error",
	args: { "aria-invalid": true },
};

export const Sizes: Story = {
	render: () => (
		<div className="flex flex-col gap-4">
			<SearchInput aria-label="Medium" />
			<SearchInput aria-label="Small" size="sm" />
		</div>
	),
	play: async ({ canvas }) => {
		const height = (name: string) =>
			canvas
				.getByRole("searchbox", { name })
				.closest("[data-slot=input-group]")
				?.getBoundingClientRect().height;
		await expect(height("Medium")).toBe(40);
		await expect(height("Small")).toBe(26);
	},
};
