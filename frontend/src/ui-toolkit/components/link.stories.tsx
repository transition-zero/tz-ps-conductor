import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Link } from "./link";

const meta = {
	component: Link,
	tags: ["draft"],
	args: { href: "#projects", children: "View all" },
} satisfies Meta<typeof Link>;

export default meta;

export const Default: StoryObj<typeof meta> = {
	play: async ({ canvas }) => {
		const link = canvas.getByRole("link", { name: "View all" });

		await expect(link).toHaveAttribute("href", "#projects");
		await expect(link.querySelector("svg")).toHaveAttribute(
			"aria-hidden",
			"true",
		);
	},
};
