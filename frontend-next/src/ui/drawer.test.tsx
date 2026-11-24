import { useState } from "react";
import { expect, onTestFinished, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent, waitFor } from "@/test/render";
import { Drawer, DrawerContent, DrawerTitle } from "@/ui/drawer";

function Sheet({
	disablePointerDismissal = false,
	onOpenChange,
}: {
	disablePointerDismissal?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const [open, setOpen] = useState(true);
	return (
		<Drawer
			open={open}
			onOpenChange={(next) => {
				onOpenChange?.(next);
				setOpen(next);
			}}
			swipeDirection="right"
			disablePointerDismissal={disablePointerDismissal}
		>
			<DrawerContent>
				<DrawerTitle>Details</DrawerTitle>
				<p>Inside</p>
			</DrawerContent>
		</Drawer>
	);
}

const viewport = () => {
	const element = document.querySelector<HTMLElement>(
		"[data-slot=drawer-viewport]",
	);
	if (!element) throw new Error("No drawer viewport");
	return element;
};

test("a press that starts inside and ends on the scrim leaves the drawer open", async () => {
	// Arrange
	const onOpenChange = vi.fn();
	renderWithQuery(<Sheet onOpenChange={onOpenChange} />);
	const inside = await screen.findByText("Inside");

	// Act
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: inside },
		{ target: viewport() },
		{ keys: "[/MouseLeft]", target: viewport() },
	]);
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(screen.getByRole("dialog", { name: "Details" })).toBeInTheDocument();
	expect(onOpenChange).not.toHaveBeenCalled();
});

test("a press that starts on the scrim and ends inside leaves the drawer open", async () => {
	// Arrange
	const onOpenChange = vi.fn();
	renderWithQuery(<Sheet onOpenChange={onOpenChange} />);
	const inside = await screen.findByText("Inside");

	// Act
	await userEvent.pointer([
		{ keys: "[MouseLeft>]", target: viewport() },
		{ target: inside },
		{ keys: "[/MouseLeft]", target: inside },
	]);
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(screen.getByRole("dialog", { name: "Details" })).toBeInTheDocument();
	expect(onOpenChange).not.toHaveBeenCalled();
});

test("a press on the scrim leaves the drawer open when pointer dismissal is off", async () => {
	// Arrange
	const onOpenChange = vi.fn();
	renderWithQuery(
		<Sheet disablePointerDismissal onOpenChange={onOpenChange} />,
	);
	await screen.findByRole("dialog", { name: "Details" });

	// Act
	await userEvent.click(viewport());
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(screen.getByRole("dialog", { name: "Details" })).toBeInTheDocument();
	expect(onOpenChange).not.toHaveBeenCalled();
});

test("a press on the scrim closes the drawer", async () => {
	// Arrange
	renderWithQuery(<Sheet />);
	await screen.findByRole("dialog", { name: "Details" });

	// Act
	await userEvent.click(viewport());

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Details" })).toBeNull(),
	);
});

test("a drawer given a container opens inside it, with no scrim", async () => {
	// Arrange
	const container = document.createElement("div");
	document.body.append(container);
	onTestFinished(() => container.remove());

	// Act
	renderWithQuery(
		<Drawer open modal={false} swipeDirection="right">
			<DrawerContent container={container}>
				<DrawerTitle>Details</DrawerTitle>
			</DrawerContent>
		</Drawer>,
	);

	// Assert
	expect(container).toContainElement(
		await screen.findByRole("dialog", { name: "Details" }),
	);
	expect(document.querySelector("[data-slot=drawer-overlay]")).toBeNull();
});
