import { expect, test, vi } from "vitest";
import { renderWithQuery, screen, userEvent } from "#/test/render";
import { DraftVersionBanner } from "./draft-version-banner";

function renderBanner(
	draftVersionId: string | undefined,
	currentVersionId: string | undefined,
) {
	const onKeep = vi.fn();
	const onDiscard = vi.fn();
	renderWithQuery(
		<DraftVersionBanner
			draftVersionId={draftVersionId}
			currentVersionId={currentVersionId}
			onKeep={onKeep}
			onDiscard={onDiscard}
		/>,
	);
	return { onKeep, onDiscard };
}

function banner() {
	return screen.queryByRole("alert");
}

test("a draft built on the current version says nothing", () => {
	// Arrange and act
	renderBanner("v1", "v1");

	// Assert
	expect(banner()).not.toBeInTheDocument();
});

test("a workflow that was never saved says nothing", () => {
	// Arrange and act
	renderBanner(undefined, undefined);

	// Assert
	expect(banner()).not.toBeInTheDocument();
});

test("a draft whose version is not yet known says nothing", () => {
	// Arrange and act
	// The editor reads the workflow after it reads the draft, so for one render it knows
	// the draft's version and not the current one.
	renderBanner("v1", undefined);

	// Assert
	expect(banner()).not.toBeInTheDocument();
});

test("a draft built on an earlier version says the workflow changed", () => {
	// Arrange and act
	renderBanner("v1", "v2");

	// Assert
	expect(banner()).toBeVisible();
	expect(banner()).toHaveTextContent(/changed since/);
});

test("the banner offers to keep the draft, and makes neither choice", async () => {
	// Arrange
	const { onKeep, onDiscard } = renderBanner("v1", "v2");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Keep my draft" }));

	// Assert
	expect(onKeep).toHaveBeenCalledOnce();
	expect(onDiscard).not.toHaveBeenCalled();
});

test("the banner offers to discard the draft", async () => {
	// Arrange
	const { onKeep, onDiscard } = renderBanner("v1", "v2");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Discard my draft" }),
	);

	// Assert
	expect(onDiscard).toHaveBeenCalledOnce();
	expect(onKeep).not.toHaveBeenCalled();
});
