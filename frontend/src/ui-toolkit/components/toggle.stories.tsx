import type { Meta, StoryObj } from "@storybook/react-vite";
import { BoldIcon } from "@transitionzero/ui/icons";
import { Toggle } from "./toggle";

const meta = {
	component: Toggle,
	tags: ["draft"],
	args: { "aria-label": "Bold", children: <BoldIcon /> },
} satisfies Meta<typeof Toggle>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
