import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { ScrollArea } from "./scroll-area";

const LINES = Array.from(
	{ length: 40 },
	(_, step) => `Iteration ${step + 1}: objective 3.845e6`,
);

const meta = {
	component: ScrollArea,
	tags: ["draft"],
	render: (args) => (
		<ScrollArea {...args} className="h-60 w-96 rounded-panel border bg-card">
			<ul className="p-4 text-sm">
				{LINES.map((line) => (
					<li key={line}>{line}</li>
				))}
			</ul>
		</ScrollArea>
	),
} satisfies Meta<typeof ScrollArea>;

export default meta;

export const Keyboard: StoryObj<typeof meta> = {
	play: async ({ canvasElement }) => {
		const viewport = canvasElement.querySelector(
			"[data-slot=scroll-area-viewport]",
		) as HTMLElement;
		const thumb = canvasElement.querySelector(
			"[data-slot=scroll-area-thumb]",
		) as HTMLElement;

		await expect(thumb).not.toBeNull();
		await userEvent.tab();
		await expect(viewport).toHaveFocus();
		await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
		await expect(getComputedStyle(thumb).backgroundColor).toBe(
			getComputedStyle(
				viewport.closest("[data-slot=scroll-area]") as HTMLElement,
			).borderTopColor,
		);
	},
};
