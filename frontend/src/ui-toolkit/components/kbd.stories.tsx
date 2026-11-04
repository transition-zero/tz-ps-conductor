import type { Meta, StoryObj } from "@storybook/react-vite";
import { Kbd, KbdGroup } from "./kbd";

const meta = {
	component: Kbd,
	tags: ["draft"],
	args: { children: "⌘K" },
} satisfies Meta<typeof Kbd>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Group: Story = {
	render: () => (
		<KbdGroup>
			<Kbd>↑</Kbd>
			<Kbd>↓</Kbd>
			<Kbd>↵</Kbd>
			<Kbd>Esc</Kbd>
		</KbdGroup>
	),
};
