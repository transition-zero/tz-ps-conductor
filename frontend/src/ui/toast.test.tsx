import { useRef } from "react";
import { expect, test } from "vitest";
import { act, renderWithQuery, screen } from "@/test/render";
import { Toaster, toast, useToastContainer } from "@/ui/toast";

function Modal({ label }: { label: string }) {
	const modal = useRef<HTMLDivElement>(null);
	useToastContainer(modal);
	return <div ref={modal} role="dialog" aria-label={label} />;
}

test("toasts show on the page once two modals close, the first opened closing first", async () => {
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

	// Act
	rerender(<Toaster>{null}</Toaster>);
	act(() => {
		toast.add({ title: "Done" });
	});

	// Assert
	expect(await screen.findByText("Done")).toBeVisible();
});
