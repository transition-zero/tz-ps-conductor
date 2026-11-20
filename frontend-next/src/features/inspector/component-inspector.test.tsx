import { act } from "react";
import { expect, onTestFinished, test } from "vitest";
import { ComponentInspector } from "@/features/inspector/component-inspector";
import { useInspector } from "@/features/inspector/use-inspector";
import { renderWithQuery } from "@/test/render";

test("the inspector starts from its closed position when it opens", () => {
	// Arrange
	const container = document.createElement("div");
	document.body.append(container);
	onTestFinished(() => {
		useInspector.setState({ target: null, shown: null });
		container.remove();
	});
	renderWithQuery(<ComponentInspector />);

	// Act
	act(() =>
		useInspector.getState().open({
			project: "p",
			name: "n",
			version: "v",
			type: "buses",
			component: "North",
			container,
			returnFocus: container,
			onClose: () => {},
		}),
	);

	// Assert
	expect(container.querySelector("[data-slot=drawer-popup]")).toHaveAttribute(
		"data-starting-style",
	);
});
