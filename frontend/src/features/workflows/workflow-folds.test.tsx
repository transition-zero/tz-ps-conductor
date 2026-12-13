import { getGetWorkflowMockHandler } from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FOLDS_STORAGE_KEY } from "@/features/workflows/constants";
import {
	isFoldedIn,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { pressOpen, RAISE_GAS, storedWorkflow } from "@/test/workflows";

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const loop = () =>
	screen.findByRole("treeitem", { name: "Loop until raise-loop" });

beforeEach(() => {
	localStorage.removeItem(FOLDS_STORAGE_KEY);
	useWorkflowFolds.setState({ folds: {} });
	server.use(getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS)));
});

afterEach(() => {
	vi.restoreAllMocks();
});

test("folds a frame to one line with its count of steps, and unfolds it", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);

	// Assert
	expect(await loop()).toHaveAttribute("aria-expanded", "false");
	expect(screen.getByText("2 steps")).toBeVisible();
	expect(
		screen.queryByRole("treeitem", { name: "Solve step solve" }),
	).toBeNull();
	await userEvent.click(
		screen.getByRole("button", { name: "Unfold raise-loop" }),
	);
	expect(
		await screen.findByRole("treeitem", { name: "Solve step solve" }),
	).toBeVisible();
	expect(await loop()).toHaveAttribute("aria-expanded", "true");
});

test("folds with ← and unfolds with → on the focused frame", async () => {
	// Arrange
	await open();
	const frame = await loop();
	frame.focus();

	// Act
	fireEvent.keyDown(frame, { key: "ArrowLeft" });

	// Assert
	expect(await loop()).toHaveAttribute("aria-expanded", "false");
	fireEvent.keyDown(frame, { key: "ArrowRight" });
	expect(await loop()).toHaveAttribute("aria-expanded", "true");
});

test("collapses every frame and expands them again from the bar", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Collapse all" }),
	);

	// Assert
	expect(await loop()).toHaveAttribute("aria-expanded", "false");
	await userEvent.click(screen.getByRole("button", { name: "Expand all" }));
	expect(await loop()).toHaveAttribute("aria-expanded", "true");
	expect(screen.getByRole("button", { name: "Collapse all" })).toBeVisible();
});

test("disables Collapse all in a workflow with no frames", async () => {
	// Arrange
	server.use(
		getGetWorkflowMockHandler(
			storedWorkflow("raise-gas", {
				...RAISE_GAS,
				steps: [{ kind: "step", id: "load", step: "workflow.load" }],
			}),
		),
	);

	// Act
	await open();

	// Assert
	expect(
		await screen.findByRole("button", { name: "Collapse all" }),
	).toBeDisabled();
});

test("keeps the folds after a reload", async () => {
	// Arrange
	await open();
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);

	// Act
	vi.resetModules();
	const { useWorkflowFolds: reloaded } = await import(
		"@/features/workflows/use-workflow-folds"
	);

	// Assert
	expect(reloaded.getState().folds).toEqual({
		[JSON.stringify(["Demo", "raise-gas"])]: ["raise-loop"],
	});
});

test("keeps folding when the browser will not store the folds", async () => {
	// Arrange
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new Error("QuotaExceededError");
	});
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Fold raise-loop" }),
	);

	// Assert
	expect(await loop()).toHaveAttribute("aria-expanded", "false");
});

test("unfolds the frames around the step the URL selects", async () => {
	// Arrange
	act(() =>
		useWorkflowFolds
			.getState()
			.setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true),
	);

	// Act
	await open("?step=raise");

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: "Change step raise" }),
	).toBeVisible();
});

test("scrolls to the step the URL selects inside a folded frame", async () => {
	// Arrange
	act(() =>
		useWorkflowFolds
			.getState()
			.setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true),
	);
	const scrolled: Element[] = [];
	vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
		this: Element,
	) {
		scrolled.push(this);
	});

	// Act
	await open("?step=raise");

	// Assert
	await screen.findByRole("treeitem", { name: "Change step raise" });
	await waitFor(() =>
		expect(
			scrolled.some(
				(element) => element.getAttribute("data-workflow-node") === "raise",
			),
		).toBe(true),
	);
});

test("leaves the draft alone when folding", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Collapse all" }),
	);

	// Assert
	expect(await loop()).toHaveAttribute("aria-expanded", "false");
	expect(screen.queryByText(/Unsaved/)).toBeNull();
});

const foldRaiseLoop = () =>
	useWorkflowFolds
		.getState()
		.setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true);

test("keeps a frame folded when it is renamed", async () => {
	// Arrange
	foldRaiseLoop();
	await open("?tab=step&step=raise-loop");
	await userEvent.click(
		await within(await screen.findByRole("tabpanel")).findByRole("button", {
			name: "raise-loop",
		}),
	);
	const box = await screen.findByRole("textbox", { name: "Step id" });
	(box as HTMLInputElement).select();

	// Act
	await userEvent.keyboard("again{Enter}");

	// Assert
	expect(
		await screen.findByRole("treeitem", { name: "Loop until again" }),
	).toHaveAttribute("aria-expanded", "false");
	expect(
		isFoldedIn(
			useWorkflowFolds.getState().folds,
			{ project: "Demo", name: "raise-gas" },
			"raise-loop",
		),
	).toBe(false);
});

test("forgets the fold of a frame the workflow no longer holds", async () => {
	// Arrange
	foldRaiseLoop();
	await open();
	await pressOpen(
		await screen.findByRole("button", { name: "More for raise-loop" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /^Delete/ }),
	);

	// Assert
	await expect
		.poll(() =>
			isFoldedIn(
				useWorkflowFolds.getState().folds,
				{ project: "Demo", name: "raise-gas" },
				"raise-loop",
			),
		)
		.toBe(false);
});

test("keeps the folds another tab stored for other workflows", () => {
	// Arrange
	localStorage.setItem(
		FOLDS_STORAGE_KEY,
		JSON.stringify({ [JSON.stringify(["Demo", "other"])]: ["loop"] }),
	);

	// Act
	useWorkflowFolds
		.getState()
		.setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true);

	// Assert
	const stored = JSON.parse(localStorage.getItem(FOLDS_STORAGE_KEY) ?? "{}");
	expect(isFoldedIn(stored, { project: "Demo", name: "other" }, "loop")).toBe(
		true,
	);
	expect(
		isFoldedIn(stored, { project: "Demo", name: "raise-gas" }, "raise-loop"),
	).toBe(true);
});

test("stores a fold, and drops the entry, when the stored folds hold a key that is not a workflow's", () => {
	// Arrange
	localStorage.setItem(
		FOLDS_STORAGE_KEY,
		JSON.stringify({
			"legacy-key": ["old-loop"],
			[JSON.stringify(["Demo", "other"])]: ["loop"],
		}),
	);

	// Act
	useWorkflowFolds
		.getState()
		.setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true);

	// Assert
	const stored = JSON.parse(localStorage.getItem(FOLDS_STORAGE_KEY) ?? "{}");
	expect(Object.keys(stored)).toHaveLength(2);
	expect(
		isFoldedIn(stored, { project: "Demo", name: "raise-gas" }, "raise-loop"),
	).toBe(true);
	expect(isFoldedIn(stored, { project: "Demo", name: "other" }, "loop")).toBe(
		true,
	);
});

test("keeps an unfold the browser would not store when another workflow's folds change", () => {
	// Arrange
	localStorage.setItem(
		FOLDS_STORAGE_KEY,
		JSON.stringify({ [JSON.stringify(["Demo", "raise-gas"])]: ["raise-loop"] }),
	);
	useWorkflowFolds.setState({
		folds: { [JSON.stringify(["Demo", "raise-gas"])]: ["raise-loop"] },
	});
	const setItem = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementationOnce(() => {
			throw new Error("QuotaExceededError");
		});
	useWorkflowFolds
		.getState()
		.setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], false);
	setItem.mockRestore();

	// Act
	useWorkflowFolds
		.getState()
		.setFolded({ project: "Demo", name: "other" }, ["loop"], true);

	// Assert
	const { folds } = useWorkflowFolds.getState();
	expect(
		isFoldedIn(folds, { project: "Demo", name: "raise-gas" }, "raise-loop"),
	).toBe(false);
	const stored = JSON.parse(localStorage.getItem(FOLDS_STORAGE_KEY) ?? "{}");
	expect(
		isFoldedIn(stored, { project: "Demo", name: "raise-gas" }, "raise-loop"),
	).toBe(false);
	expect(isFoldedIn(stored, { project: "Demo", name: "other" }, "loop")).toBe(
		true,
	);
});

test("leaves the stored folds as another window wrote them when an old version is folded", () => {
	// Arrange
	useWorkflowFolds.setState({
		folds: { [JSON.stringify(["Demo", "raise-gas"])]: ["raise-loop"] },
	});
	const written = JSON.stringify({
		[JSON.stringify(["Demo", "other"])]: ["loop"],
	});
	localStorage.setItem(FOLDS_STORAGE_KEY, written);

	// Act
	useWorkflowFolds
		.getState()
		.setFolded(
			{ project: "Demo", name: "raise-gas", version: "raise-gas-v1" },
			["raise-loop"],
			true,
		);

	// Assert
	expect(
		isFoldedIn(
			useWorkflowFolds.getState().folds,
			{ project: "Demo", name: "raise-gas", version: "raise-gas-v1" },
			"raise-loop",
		),
	).toBe(true);
	expect(localStorage.getItem(FOLDS_STORAGE_KEY)).toBe(written);
});

test("moves a workflow's folds to its new name", () => {
	// Arrange
	const { setFolded } = useWorkflowFolds.getState();
	setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true);
	setFolded(
		{ project: "Demo", name: "raise-gas", version: "v6" },
		["raise-loop"],
		true,
	);

	// Act
	useWorkflowFolds.getState().moveFolds("Demo", "raise-gas", "raise-gas-price");

	// Assert
	const { folds } = useWorkflowFolds.getState();
	const stored = JSON.parse(localStorage.getItem(FOLDS_STORAGE_KEY) ?? "{}");
	for (const held of [folds, stored]) {
		expect(
			isFoldedIn(
				held,
				{ project: "Demo", name: "raise-gas-price" },
				"raise-loop",
			),
		).toBe(true);
		expect(
			isFoldedIn(held, { project: "Demo", name: "raise-gas" }, "raise-loop"),
		).toBe(false);
	}
	expect(
		isFoldedIn(
			folds,
			{ project: "Demo", name: "raise-gas", version: "v6" },
			"raise-loop",
		),
	).toBe(false);
});

test("keeps a move the browser would not store when another workflow's folds change", () => {
	// Arrange
	const { setFolded } = useWorkflowFolds.getState();
	setFolded({ project: "Demo", name: "raise-gas" }, ["raise-loop"], true);
	const setItem = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementationOnce(() => {
			throw new Error("QuotaExceededError");
		});
	useWorkflowFolds.getState().moveFolds("Demo", "raise-gas", "raise-gas-price");
	setItem.mockRestore();

	// Act
	setFolded({ project: "Demo", name: "other" }, ["loop"], true);

	// Assert
	const { folds } = useWorkflowFolds.getState();
	for (const held of [
		folds,
		JSON.parse(localStorage.getItem(FOLDS_STORAGE_KEY) ?? "{}"),
	]) {
		expect(
			isFoldedIn(
				held,
				{ project: "Demo", name: "raise-gas-price" },
				"raise-loop",
			),
		).toBe(true);
		expect(
			isFoldedIn(held, { project: "Demo", name: "raise-gas" }, "raise-loop"),
		).toBe(false);
	}
});
