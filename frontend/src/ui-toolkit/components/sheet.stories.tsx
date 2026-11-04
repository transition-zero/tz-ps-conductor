import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { overlayColour } from "../lib/resolved-colour";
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
	onBehind,
}: {
	side: "right" | "bottom";
	defaultOpen?: boolean;
	onBehind?: () => void;
}) {
	const title = side === "right" ? "Quick look" : "Solver logs";
	return (
		<Sheet defaultOpen={defaultOpen} modal={side !== "bottom"}>
			<Button variant="ghost" onClick={onBehind}>
				Behind
			</Button>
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
	args: { side: "right", onBehind: fn() },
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
		await expect(
			getComputedStyle(
				document.querySelector("[data-slot=sheet-overlay]") as HTMLElement,
			).backgroundColor,
		).toBe(overlayColour());

		await waitFor(() =>
			expect(sheet).toContainElement(document.activeElement as HTMLElement),
		);
		await userEvent.tab();
		await userEvent.tab();
		await userEvent.tab();
		await waitFor(() =>
			expect(sheet).toContainElement(document.activeElement as HTMLElement),
		);
	},
};

// A non-modal popup's focus guards are aria-hidden and focusable by design: they hand
// focus on to the page. Axe still checks every other aria-hidden element.
export const BottomOpen: Story = {
	args: { side: "bottom", defaultOpen: true },
	parameters: {
		a11y: {
			config: {
				rules: [
					{
						id: "aria-hidden-focus",
						selector: '[aria-hidden="true"]:not([data-base-ui-focus-guard])',
					},
				],
			},
		},
	},
	play: async ({ args }) => {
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
		await expect(
			document.querySelector("[data-slot=sheet-overlay]"),
		).toBeNull();

		const behind = screen.getByRole("button", { name: "Behind" });
		await userEvent.click(behind);
		await expect(args.onBehind).toHaveBeenCalledOnce();
		behind.focus();
		await expect(behind).toHaveFocus();
	},
};

function keyboard(side: "right" | "bottom"): Story {
	return {
		args: { side },
		play: async ({ canvas }) => {
			const trigger = canvas.getByRole("button", { name: /^Open / });

			await userEvent.tab();
			await userEvent.tab();
			await expect(trigger).toHaveFocus();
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
