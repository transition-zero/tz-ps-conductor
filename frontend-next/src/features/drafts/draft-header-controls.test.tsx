import { beforeEach, expect, test } from "vitest";
import { editField } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
	updateDraft,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { arrange, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const KEY = draftKey("gb", "zonal");

beforeEach(() => {
	arrange();
});

// As a page that was open before would have left it, in `frontend/`'s format.
function storeDraft(entries: unknown[], extra: Record<string, unknown> = {}) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries,
		series: {},
		...extra,
	});
}

const update = (name: string, field: string, from: unknown, to: unknown) => ({
	op: "update",
	type: "generators",
	name,
	patch: { [field]: to },
	before: { [field]: from },
});

function edit(name: string, field: string, value: unknown) {
	act(() =>
		useDraftUndo
			.getState()
			.undoable("gb", "zonal", () =>
				updateDraft("gb", "zonal", "v7", (draft) =>
					editField(
						draft,
						{ type: "generators", name },
						field,
						value,
						undefined,
					),
				),
			),
	);
}

const chip = () => screen.findByRole("button", { name: /^Version 3/ });

async function expectChip(text: string | RegExp) {
	const found = await chip();
	await waitFor(() => expect(found).toHaveTextContent(text));
}

test("a draft stored before the page loaded shows in the version chip", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20), update("g2", "p_nom", 5, 6)]);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Version 3, draft with 2 changes, open versions",
		}),
	).toHaveTextContent("V3 · Draft · 2 changes");
	expect(screen.getByRole("button", { name: "Discard" })).toBeVisible();
});

test("an edit survives a reload", async () => {
	// Arrange
	const first = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await act(() => draftsSettled());
	first.unmount();
	forgetLoadedDrafts();

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await expectChip("V3 · Draft · 1 change");
});

test("Discard empties the draft once confirmed", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Discard the draft?",
	});
	expect(
		within(dialog).getByRole("list", { name: "Changes to discard" }),
	).toHaveTextContent("p_nom: 10 → 20");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	await expectChip(/^V3$/);
	expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("Keep editing leaves the draft as it was", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Keep editing" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	await expectChip("V3 · Draft · 1 change");
});

test("Discard empties the series part too", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)], {
		series: { generators: { p_max_pu: { g1: { "0": "0.5" } } } },
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined(),
	);
});

test("an edit keeps the series part it found", async () => {
	// Arrange
	const series = { generators: { p_max_pu: { g1: { "0": "0.5" } } } };
	storeDraft([update("g1", "p_nom", 10, 20)], { series });
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();

	// Act
	edit("g2", "p_nom", 7);
	await act(() => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toMatchObject({
		series,
		entries: [update("g1", "p_nom", 10, 20), update("g2", "p_nom", null, 7)],
	});
});

test("Undo takes back the last edit, then the one before", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const undo = await screen.findByRole("button", { name: "Undo last edit" });
	expect(undo).toBeDisabled();
	edit("g1", "p_nom", 30);
	edit("g2", "p_nom", 40);
	await expectChip("V3 · Draft · 2 changes");

	// Act
	await userEvent.click(undo);

	// Assert
	await expectChip("V3 · Draft · 1 change");
	await userEvent.click(undo);
	await expectChip(/^V3$/);
	expect(undo).toBeDisabled();
	await act(() => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("⌘Z takes back the last edit, but not from a text field", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	edit("g2", "p_nom", 40);
	const search = await screen.findByRole("searchbox", { name: "Filter rows" });

	// Act
	fireEvent.keyDown(search, { key: "z", metaKey: true });
	await act(() => Promise.resolve());
	await expectChip("V3 · Draft · 2 changes");
	fireEvent.keyDown(document.body, { key: "z", metaKey: true });

	// Assert
	await expectChip("V3 · Draft · 1 change");
});

test("Undo has nothing to take back once the draft is discarded", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await chip();
	edit("g1", "p_nom", 30);
	await userEvent.click(await screen.findByRole("button", { name: "Discard" }));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Discard the draft?" }),
		).toBeNull(),
	);
	expect(screen.getByRole("button", { name: "Undo last edit" })).toBeDisabled();
});

test("the version chip's menu holds the draft and its Discard", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await userEvent.click(await chip());

	// Assert
	expect(await screen.findByText("Draft · 1 unsaved change")).toHaveTextContent(
		"Draft · 1 unsaved change· on v3",
	);
	await userEvent.click(screen.getByRole("menuitem", { name: "Discard" }));
	expect(
		await screen.findByRole("dialog", { name: "Discard the draft?" }),
	).toBeVisible();
});

test("an earlier version shows no draft and no draft controls", async () => {
	// Arrange
	storeDraft([update("g1", "p_nom", 10, 20)]);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});

	// Assert
	expect(
		await screen.findByRole("button", { name: /^Version 3, read-only/ }),
	).not.toHaveTextContent("Draft");
	expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});
