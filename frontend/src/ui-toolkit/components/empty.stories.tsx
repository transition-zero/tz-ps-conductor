import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./empty";

const meta = {
	component: Empty,
	tags: ["draft"],
	render: (args) => (
		<Empty {...args}>
			<EmptyHeader>
				<EmptyTitle>No runs yet</EmptyTitle>
				<EmptyDescription>
					Configure the solver and press Solve.
				</EmptyDescription>
			</EmptyHeader>
		</Empty>
	),
} satisfies Meta<typeof Empty>;

export default meta;

export const Default: StoryObj<typeof meta> = {
	play: async ({ canvas }) => {
		const title = canvas.getByText("No runs yet");

		await expect(getComputedStyle(title).fontSize).toBe("14px");
		await expect(getComputedStyle(title).fontWeight).toBe("500");
		await expect(
			getComputedStyle(
				canvas.getByText("Configure the solver and press Solve."),
			).fontSize,
		).toBe("14px");
	},
};
