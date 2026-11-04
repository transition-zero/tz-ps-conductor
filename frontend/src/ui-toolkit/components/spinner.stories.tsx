import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Spinner } from "./spinner";

const meta = {
	component: Spinner,
	tags: ["draft"],
} satisfies Meta<typeof Spinner>;

export default meta;

export const Default: StoryObj<typeof meta> = {
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("status", { name: "Loading" })).toBeVisible();
	},
};
