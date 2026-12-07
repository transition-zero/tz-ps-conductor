import { expect, test } from "vitest";
import {
	takeReturnFocus,
	useReturnFocus,
} from "@/features/statistics/use-return-focus";

const frame = () =>
	new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

test("a queued focus attempt does not move focus once a key has cancelled the request", async () => {
	// Arrange
	const button = document.createElement("button");
	document.body.append(button);
	button.disabled = true;
	const request = { kind: "add", project: "gb", network: "zonal" } as const;
	useReturnFocus.getState().ask(request);
	takeReturnFocus(button, request);

	// Act
	document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
	button.disabled = false;
	await frame();
	await frame();

	// Assert
	expect(button).not.toHaveFocus();
	button.remove();
});

test("a focus attempt that fails at first is retried while its request stands", async () => {
	// Arrange
	const button = document.createElement("button");
	document.body.append(button);
	button.disabled = true;
	const request = { kind: "add", project: "gb", network: "zonal" } as const;
	useReturnFocus.getState().ask(request);

	// Act
	takeReturnFocus(button, request);
	button.disabled = false;
	await frame();
	await frame();

	// Assert
	expect(button).toHaveFocus();
	button.remove();
});
