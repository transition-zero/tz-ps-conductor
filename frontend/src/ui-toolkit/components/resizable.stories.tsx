import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "./resizable";

const meta = {
	component: ResizablePanelGroup,
	tags: ["draft"],
	args: { orientation: "vertical" },
	render: (args) => (
		<div className="h-[480px] w-[720px] bg-background">
			<ResizablePanelGroup {...args}>
				<ResizablePanel defaultSize="60%" minSize="20%">
					<div className="p-4 text-sm">Map</div>
				</ResizablePanel>
				<ResizableHandle withHandle aria-label="Resize table" />
				<ResizablePanel minSize="20%">
					<div className="p-4 text-sm">Table</div>
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	),
} satisfies Meta<typeof ResizablePanelGroup>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const handle = canvas.getByRole("separator", { name: "Resize table" });
		const grip = handle.firstElementChild as HTMLElement;

		await expect(grip.getBoundingClientRect().width).toBe(36);
		await expect(grip.getBoundingClientRect().height).toBe(4);
	},
};

export const Keyboard: Story = {
	play: async ({ canvas }) => {
		const handle = canvas.getByRole("separator", { name: "Resize table" });
		const map = canvas.getByText("Map").parentElement as HTMLElement;
		const before = map.offsetHeight;

		await userEvent.tab();
		await expect(handle).toHaveFocus();
		await userEvent.keyboard("{ArrowDown}");
		await waitFor(() => expect(map.offsetHeight).toBeGreaterThan(before));

		await userEvent.keyboard("{ArrowUp}{ArrowUp}");
		await waitFor(() => expect(map.offsetHeight).toBeLessThan(before));
	},
};
