import { expect, test } from "vitest";
import { isBetaOn, turnBetaModeOn } from "#/features/beta/beta-mode";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import { getGetWorkflowRunMockHandler } from "#/sdk/generated/workflow-runs/workflow-runs.msw";
import { project, projectPage, workflowRun } from "#/test/fixtures";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const ARROWS =
	"{ArrowUp}{ArrowUp}{ArrowDown}{ArrowDown}{ArrowLeft}{ArrowRight}{ArrowLeft}{ArrowRight}";
const KONAMI_CODE = `${ARROWS}ba`;

async function renderShell(initialLocation = "/projects") {
	await renderWithRouter({ initialLocation });
	return userEvent.setup();
}

// The dialog takes focus after it shows, and a key typed before then misses it.
async function openSettings(user: ReturnType<typeof userEvent.setup>) {
	await user.click(
		within(await screen.findByRole("complementary")).getByRole("button", {
			name: "Settings",
		}),
	);
	const dialog = await screen.findByRole("dialog", { name: "Settings" });
	await waitFor(() =>
		expect(dialog.contains(document.activeElement)).toBe(true),
	);
	return dialog;
}

// By pointer: a key such as Escape would also break a sequence in progress.
async function closeSettings(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "Close" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
}

function betaSetting() {
	return screen.queryByRole("checkbox", { name: "Beta features" });
}

test("the Settings link in the rail opens Settings, which shows no beta setting", async () => {
	// Arrange
	const user = await renderShell();

	// Act
	const dialog = await openSettings(user);

	// Assert
	expect(dialog).toBeInTheDocument();
	expect(betaSetting()).not.toBeInTheDocument();
});

test("the Konami code on Settings shows the beta setting, with beta mode off", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);

	// Act
	await user.keyboard(KONAMI_CODE);

	// Assert
	expect(betaSetting()).not.toBeChecked();
});

test("the Konami code shows the beta setting after a third ↑ before it", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);

	// Act
	await user.keyboard(`{ArrowUp}${KONAMI_CODE}`);

	// Assert
	expect(betaSetting()).toBeInTheDocument();
});

test("the B and the A of the Konami code count in upper case", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);

	// Act
	await user.keyboard(`${ARROWS}{Shift>}B{/Shift}{Shift>}A{/Shift}`);

	// Assert
	expect(betaSetting()).toBeInTheDocument();
});

test("a sequence with one key out of order shows no beta setting", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);

	// Act
	await user.keyboard(
		"{ArrowUp}{ArrowDown}{ArrowUp}{ArrowDown}{ArrowLeft}{ArrowRight}{ArrowLeft}{ArrowRight}ba",
	);

	// Assert
	expect(betaSetting()).not.toBeInTheDocument();
});

test("the beta setting turns beta mode on, and shows at the next visit while beta mode is on", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);
	await user.keyboard(KONAMI_CODE);

	// Act
	await user.click(screen.getByRole("checkbox", { name: "Beta features" }));

	// Assert
	expect(isBetaOn("workflows")).toBe(true);
	await closeSettings(user);
	await openSettings(user);
	expect(betaSetting()).toBeChecked();
});

test("the beta setting turned on loads the page that beta mode hid, at the same address", async () => {
	// Arrange
	server.use(
		getGetWorkflowRunMockHandler(
			workflowRun("3f2a9c0d5e", { name: "raise-gas" }),
		),
	);
	const user = await renderShell("/workflow-runs/3f2a9c0d5e");
	await screen.findByText("Page not found");
	await openSettings(user);
	await user.keyboard(KONAMI_CODE);

	// Act
	await user.click(screen.getByRole("checkbox", { name: "Beta features" }));

	// Assert
	await closeSettings(user);
	expect(
		await screen.findByRole("heading", { level: 1, name: "raise-gas" }),
	).toBeInTheDocument();
	expect(screen.queryByText("Page not found")).not.toBeInTheDocument();
});

test("the beta setting turned off stays until Settings closes, and the next visit needs the code again", async () => {
	// Arrange
	turnBetaModeOn();
	const user = await renderShell();
	await openSettings(user);

	// Act
	await user.click(screen.getByRole("checkbox", { name: "Beta features" }));

	// Assert
	expect(isBetaOn("workflows")).toBe(false);
	expect(betaSetting()).not.toBeChecked();
	await closeSettings(user);
	await openSettings(user);
	expect(betaSetting()).not.toBeInTheDocument();
});

test("the keys of one visit to Settings do not count at the next", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);
	await user.keyboard(ARROWS);
	await closeSettings(user);

	// Act
	await openSettings(user);
	await user.keyboard("ba");

	// Assert
	expect(betaSetting()).not.toBeInTheDocument();
});

test("the Konami code typed in a grid does not count, and the grid keeps its keys", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("Acme", { updated_at: "2026-10-02T09:00:00Z" }),
				project("Sandbox", { updated_at: "2026-10-01T09:00:00Z" }),
			]),
		),
	);
	const user = await renderShell();
	const acme = await screen.findByTestId(
		gridTestId.cell("Acme", "description"),
	);
	act(() => acme.focus());

	// Act
	await user.keyboard(`{ArrowDown}${KONAMI_CODE}`);

	// Assert
	expect(
		screen.getByTestId(gridTestId.cell("Sandbox", "description")),
	).toHaveFocus();
	await openSettings(user);
	expect(betaSetting()).not.toBeInTheDocument();
});

test("Ctrl+B on Settings still hides the sidebar, and is not the B of the Konami code", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);

	// Act
	await user.keyboard(`${ARROWS}{Control>}b{/Control}a`);

	// Assert
	expect(
		screen.getByRole("button", { name: "Show sidebar", hidden: true }),
	).toBeInTheDocument();
	expect(betaSetting()).not.toBeInTheDocument();
});

test("the Konami code prevents no key it reads", async () => {
	// Arrange
	const user = await renderShell();
	await openSettings(user);
	const pressed: KeyboardEvent[] = [];
	const record = (event: KeyboardEvent) => pressed.push(event);
	window.addEventListener("keydown", record, true);

	// Act
	await user.keyboard(KONAMI_CODE);

	// Assert
	window.removeEventListener("keydown", record, true);
	expect(betaSetting()).toBeInTheDocument();
	expect(pressed.filter((event) => event.defaultPrevented)).toEqual([]);
	expect(pressed.map((event) => event.key)).toEqual([
		"ArrowUp",
		"ArrowUp",
		"ArrowDown",
		"ArrowDown",
		"ArrowLeft",
		"ArrowRight",
		"ArrowLeft",
		"ArrowRight",
		"b",
		"a",
	]);
});
