import type { Meta, StoryObj } from "@storybook/react-vite";
import { Trash2Icon } from "@transitionzero/ui/icons";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { overlayColour } from "../lib/resolved-colour";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "./alert-dialog";
import { Button } from "./button";

function DeleteNetwork({
	onDelete,
	defaultOpen,
}: {
	onDelete: () => void;
	defaultOpen?: boolean;
}) {
	const [open, setOpen] = useState(defaultOpen ?? false);
	return (
		<AlertDialog open={open} onOpenChange={setOpen}>
			<AlertDialogTrigger render={<Button variant="outline" />}>
				Delete network
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete GB zonal · 2019?</AlertDialogTitle>
					<AlertDialogDescription>
						This cannot be undone. The network and all its versions are removed.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						onClick={() => {
							onDelete();
							setOpen(false);
						}}
					>
						<Trash2Icon data-icon="inline-start" />
						Delete
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

const meta = {
	component: DeleteNetwork,
	tags: ["draft"],
	args: { onDelete: fn() },
	// The destructive button's text is under 4.5:1 on its tint; the Button's own story says so.
	parameters: { a11y: { test: "todo" } },
} satisfies Meta<typeof DeleteNetwork>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
	args: { defaultOpen: true },
	play: async () => {
		const dialog = await screen.findByRole("alertdialog");
		const footer = screen
			.getByRole("button", { name: "Cancel" })
			.closest("[data-slot=alert-dialog-footer]") as HTMLElement;

		await expect(dialog.offsetWidth).toBe(440);
		await expect(getComputedStyle(dialog).borderRadius).toBe("20px");
		await expect(
			getComputedStyle(screen.getByText("Delete GB zonal · 2019?")).fontSize,
		).toBe("16px");
		await expect(getComputedStyle(footer).borderTopWidth).toBe("1px");
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Close" })).toBeVisible(),
		);
		await expect(
			getComputedStyle(
				document.querySelector(
					"[data-slot=alert-dialog-overlay]",
				) as HTMLElement,
			).backgroundColor,
		).toBe(overlayColour());
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", { name: "Delete network" });

		await userEvent.tab();
		await userEvent.keyboard("{Enter}");
		const dialog = await screen.findByRole("alertdialog");
		await waitFor(() => expect(dialog).toBeVisible());
		const cancel = screen.getByRole("button", { name: "Cancel" });
		await waitFor(() => expect(cancel).toHaveFocus());

		await userEvent.tab();
		await expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
		await userEvent.tab();
		await expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
		await userEvent.tab();
		await waitFor(() => expect(cancel).toHaveFocus());

		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
		await expect(args.onDelete).not.toHaveBeenCalled();
	},
};

export const Choose: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Delete network" }),
		);
		await screen.findByRole("alertdialog");
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus(),
		);
		await userEvent.keyboard("{Tab}{Enter}");

		await expect(args.onDelete).toHaveBeenCalledOnce();
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	},
};
