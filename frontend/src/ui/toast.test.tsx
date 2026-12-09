import { useRef } from "react";
import { expect, test } from "vitest";
import { act, renderWithQuery, screen, within } from "@/test/render";
import { Toaster, toast, useToastContainer } from "@/ui/toast";

function Modal({ label }: { label: string }) {
	const modal = useRef<HTMLDivElement>(null);
	useToastContainer(modal);
	return <div ref={modal} role="dialog" aria-label={label} />;
}

test("toasts stay in the modal still open when the one opened before it closes, and show on the page once both close", async () => {
	// Arrange
	const { rerender } = renderWithQuery(
		<Toaster>
			<Modal key="first" label="First" />
			<Modal key="second" label="Second" />
		</Toaster>,
	);
	rerender(
		<Toaster>
			<Modal key="second" label="Second" />
		</Toaster>,
	);
	act(() => {
		toast.add({ title: "In the second" });
	});
	expect(
		await within(screen.getByRole("dialog", { name: "Second" })).findByText(
			"In the second",
		),
	).toBeVisible();

	// Act
	rerender(<Toaster>{null}</Toaster>);
	act(() => {
		toast.add({ title: "Done" });
	});

	// Assert
	expect(await screen.findByText("Done")).toBeVisible();
});
