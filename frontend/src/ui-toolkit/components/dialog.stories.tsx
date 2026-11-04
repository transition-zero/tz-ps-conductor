import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { overlayColour } from "../lib/resolved-colour";
import { Button } from "./button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "./dialog";
import { Field, FieldLabel } from "./field";
import { Input } from "./input";

function NewNetwork({
	onCreate,
	defaultOpen,
}: {
	onCreate: () => void;
	defaultOpen?: boolean;
}) {
	return (
		<Dialog defaultOpen={defaultOpen}>
			<DialogTrigger render={<Button />}>New network</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>New blank network</DialogTitle>
					<DialogDescription>
						One line that says what this dialog does.
					</DialogDescription>
				</DialogHeader>
				<DialogBody>
					<Field>
						<FieldLabel htmlFor="network-name">Name</FieldLabel>
						<Input id="network-name" placeholder="Untitled network" />
					</Field>
				</DialogBody>
				<DialogFooter>
					<DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
					<DialogClose render={<Button onClick={onCreate} />}>
						Create network
					</DialogClose>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

const meta = {
	component: NewNetwork,
	tags: ["draft"],
	args: { onCreate: fn() },
} satisfies Meta<typeof NewNetwork>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
	args: { defaultOpen: true },
	play: async () => {
		const dialog = await screen.findByRole("dialog");
		const title = screen.getByText("New blank network");
		const description = screen.getByText(
			"One line that says what this dialog does.",
		);
		const footer = screen
			.getByRole("button", { name: "Cancel" })
			.closest("[data-slot=dialog-footer]") as HTMLElement;

		await expect(dialog.offsetWidth).toBe(560);
		await expect(getComputedStyle(dialog).borderRadius).toBe("20px");
		await expect(getComputedStyle(title).fontSize).toBe("16px");
		await expect(getComputedStyle(description).fontSize).toBe("13px");
		await expect(getComputedStyle(footer).borderTopWidth).toBe("1px");
		await expect(
			screen.getByRole("button", { name: "Close" }).offsetHeight,
		).toBe(26);
		await expect(
			getComputedStyle(
				document.querySelector("[data-slot=dialog-overlay]") as HTMLElement,
			).backgroundColor,
		).toBe(overlayColour());
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", { name: "New network" });

		await userEvent.tab();
		await userEvent.keyboard("{Enter}");
		const dialog = await screen.findByRole("dialog");
		await waitFor(() => expect(dialog).toBeVisible());
		const name = screen.getByRole("textbox", { name: "Name" });
		await waitFor(() => expect(name).toHaveFocus());

		await userEvent.tab();
		await expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
		await userEvent.tab();
		await userEvent.tab();
		await expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
		await userEvent.tab();
		await waitFor(() => expect(name).toHaveFocus());

		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
		await expect(args.onCreate).not.toHaveBeenCalled();
	},
};

export const Choose: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", { name: "New network" });

		await userEvent.click(trigger);
		await screen.findByRole("dialog");
		await userEvent.click(
			screen.getByRole("button", { name: "Create network" }),
		);

		await expect(args.onCreate).toHaveBeenCalledOnce();
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
	},
};
