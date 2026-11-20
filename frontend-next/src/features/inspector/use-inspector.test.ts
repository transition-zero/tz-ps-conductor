import { expect, test } from "vitest";
import {
	type InspectorTarget,
	useInspector,
} from "@/features/inspector/use-inspector";

function target(component: string): InspectorTarget {
	const element = document.createElement("div");
	return {
		project: "p",
		name: "n",
		version: "v",
		type: "buses",
		component,
		container: element,
		returnFocus: element,
		onClose: () => {},
	};
}

test("a closed inspector keeps showing its target until its close has finished", () => {
	// Arrange
	const north = target("North");
	useInspector.getState().open(north);

	// Act
	useInspector.getState().close();

	// Assert
	expect(useInspector.getState()).toMatchObject({ target: null, shown: north });

	// Act
	useInspector.getState().closed();

	// Assert
	expect(useInspector.getState()).toMatchObject({ target: null, shown: null });
});

test("an inspector opened again before its close finished keeps its new target", () => {
	// Arrange
	const south = target("South");
	useInspector.getState().open(target("North"));
	useInspector.getState().close();

	// Act
	useInspector.getState().open(south);
	useInspector.getState().closed();

	// Assert
	expect(useInspector.getState()).toMatchObject({
		target: south,
		shown: south,
	});
});
