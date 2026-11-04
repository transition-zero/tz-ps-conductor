import type { Meta, StoryObj } from "@storybook/react-vite";
import { LayoutGridIcon, MapIcon } from "@transitionzero/ui/icons";
import { expect, userEvent } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

const meta = {
	component: Tabs,
	tags: ["draft"],
	args: { defaultValue: "overview" },
	render: (args) => (
		<Tabs {...args}>
			<TabsList>
				<TabsTrigger value="overview">
					<LayoutGridIcon data-icon="inline-start" />
					Overview
				</TabsTrigger>
				<TabsTrigger value="map">
					<MapIcon data-icon="inline-start" />
					Map
				</TabsTrigger>
				<TabsTrigger value="components">Components</TabsTrigger>
			</TabsList>
			<TabsContent value="overview">The overview.</TabsContent>
			<TabsContent value="map">The map.</TabsContent>
			<TabsContent value="components">The components.</TabsContent>
		</Tabs>
	),
} satisfies Meta<typeof Tabs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const active = canvas.getByRole("tab", { name: "Overview" });
		const inactive = canvas.getByRole("tab", { name: "Map" });

		await expect(active.getBoundingClientRect().height).toBe(40);
		await expect(getComputedStyle(active).fontWeight).toBe("500");
		await expect(getComputedStyle(inactive).fontWeight).toBe("400");
	},
};

export const ActiveUnderline: Story = {
	play: async ({ canvas }) => {
		const active = canvas.getByRole("tab", { name: "Overview" });

		await expect(getComputedStyle(active, "::after").backgroundColor).toBe(
			resolvedColour("--brand"),
		);
	},
};

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(canvas.getByRole("tab", { name: "Overview" })).toHaveFocus();

		await userEvent.keyboard("{ArrowRight}");
		await expect(canvas.getByRole("tab", { name: "Map" })).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(canvas.getByRole("tab", { name: "Map" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(canvas.getByText("The map.")).toBeVisible();
	},
};
