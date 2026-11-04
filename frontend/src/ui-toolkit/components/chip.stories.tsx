import type { Meta, StoryObj } from "@storybook/react-vite";
import { Chip } from "./chip";

const meta = {
	component: Chip,
	tags: ["draft"],
	args: { children: "HiGHS" },
} satisfies Meta<typeof Chip>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
