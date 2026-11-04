import type { Meta, StoryObj } from "@storybook/react-vite";
import { Separator } from "./separator";

const meta = {
	component: Separator,
	tags: ["draft"],
	render: () => (
		<div className="flex w-72 flex-col gap-3 text-sm">
			Basics
			<Separator />
			Capacity
		</div>
	),
} satisfies Meta<typeof Separator>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
