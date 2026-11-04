import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { Button } from "./button";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetFooter,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "./sheet";

function QuickLook({
	side,
	defaultOpen,
}: {
	side: "right" | "bottom";
	defaultOpen?: boolean;
}) {
	const title = side === "right" ? "Quick look" : "Solver logs";
	return (
		<Sheet defaultOpen={defaultOpen}>
			<SheetTrigger render={<Button variant="outline" />}>
				Open {title.toLowerCase()}
			</SheetTrigger>
			<SheetContent side={side}>
				<SheetHeader>
					<SheetTitle>{title}</SheetTitle>
				</SheetHeader>
				<div className="flex-1 overflow-auto p-4 text-foreground-secondary">
					GB zonal · 2019
				</div>
				{side === "right" && (
					<SheetFooter>
						<SheetClose render={<Button />}>Open</SheetClose>
					</SheetFooter>
				)}
			</SheetContent>
		</Sheet>
	);
}

const meta = {
	component: QuickLook,
	tags: ["draft"],
	args: { side: "right" },
} satisfies Meta<typeof QuickLook>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Right: Story = {};

export const Bottom: Story = { args: { side: "bottom" } };

export const RightOpen: Story = {
	args: { defaultOpen: true },
	play: async () => {
		const sheet = await screen.findByRole("dialog");
		const header = screen
			.getByText("Quick look")
			.closest("[data-slot=sheet-header]") as HTMLElement;

		await expect(sheet.offsetWidth).toBe(480);
		await expect(window.innerWidth - sheet.offsetLeft - sheet.offsetWidth).toBe(
			8,
		);
		await expect(sheet.offsetTop).toBe(8);
		await expect(getComputedStyle(sheet).borderRadius).toBe("20px");
		await expect(header.offsetHeight).toBe(48);
		await expect(
			screen.getByRole("button", { name: "Close" }).offsetHeight,
		).toBe(26);
	},
};

export const BottomOpen: Story = {
	args: { side: "bottom", defaultOpen: true },
	play: async () => {
		const sheet = await screen.findByRole("dialog");
		const header = screen
			.getByText("Solver logs")
			.closest("[data-slot=sheet-header]") as HTMLElement;

		await expect(sheet.offsetWidth).toBe(window.innerWidth);
		await expect(sheet.offsetTop + sheet.offsetHeight).toBe(window.innerHeight);
		await expect(sheet.offsetHeight).toBe(window.innerHeight / 2);
		await expect(header.offsetHeight).toBe(44);
		await expect(
			screen.getByRole("button", { name: "Close" }).offsetHeight,
		).toBe(30);
	},
};

function keyboard(side: "right" | "bottom"): Story {
	return {
		args: { side },
		play: async ({ canvas }) => {
			const trigger = canvas.getByRole("button", { name: /^Open / });

			await userEvent.tab();
			await userEvent.keyboard("{Enter}");
			const sheet = await screen.findByRole("dialog");
			await waitFor(() => expect(sheet).toBeVisible());
			await waitFor(() =>
				expect(sheet).toContainElement(document.activeElement as HTMLElement),
			);

			await userEvent.keyboard("{Escape}");
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			await waitFor(() => expect(trigger).toHaveFocus());
		},
	};
}

export const RightKeyboard = keyboard("right");
export const BottomKeyboard = keyboard("bottom");
