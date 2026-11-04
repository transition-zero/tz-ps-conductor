import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { Button } from "./button";
import { Toaster, toast } from "./toast";

function Example() {
	return (
		<Toaster>
			<Button
				onClick={() =>
					toast.add({
						title: "Created Iberia 2035.",
						type: "success",
						actionProps: { children: "Open" },
					})
				}
			>
				Create
			</Button>
		</Toaster>
	);
}

const meta = {
	component: Example,
	tags: ["draft"],
} satisfies Meta<typeof Example>;

export default meta;

export const Default: StoryObj<typeof meta> = {
	play: async ({ canvas }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Create" }));
		const toastElement = await screen.findByRole("dialog", {
			name: "Created Iberia 2035.",
		});
		await expect(screen.getByRole("button", { name: "Open" })).toBeVisible();

		await userEvent.hover(toastElement);

		await userEvent.click(screen.getByRole("button", { name: "Close toast" }));
		await waitFor(() =>
			expect(screen.queryByText("Created Iberia 2035.")).toBeNull(),
		);
	},
};
