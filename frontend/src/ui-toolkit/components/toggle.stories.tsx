import type { Meta, StoryObj } from "@storybook/react-vite";
import { BoldIcon } from "lucide-react";
import { Toggle } from "./toggle";

const meta = {
	component: Toggle,
	tags: ["draft"],
	args: { "aria-label": "Bold", children: <BoldIcon /> },
} satisfies Meta<typeof Toggle>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
