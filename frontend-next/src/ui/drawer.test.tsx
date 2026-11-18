import { useState } from "react";
import { expect, test } from "vitest";
import { renderWithQuery, screen, userEvent, waitFor } from "@/test/render";
import { Drawer, DrawerContent, DrawerTitle } from "@/ui/drawer";

function Sheet({
	disablePointerDismissal = false,
}: {
	disablePointerDismissal?: boolean;
}) {
	const [open, setOpen] = useState(true);
	return (
		<Drawer
			open={open}
			onOpenChange={setOpen}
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
	renderWithQuery(<Sheet />);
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
});

test("a press on the scrim leaves the drawer open when pointer dismissal is off", async () => {
	// Arrange
	renderWithQuery(<Sheet disablePointerDismissal />);
	await screen.findByRole("dialog", { name: "Details" });

	// Act
	await userEvent.click(viewport());
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(screen.getByRole("dialog", { name: "Details" })).toBeInTheDocument();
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
