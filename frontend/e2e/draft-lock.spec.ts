import { test } from "@playwright/test";
import { createDsl } from "./draft-lock/create-dsl";
import type { Dsl } from "./draft-lock/dsl";

test.describe.configure({ timeout: 60_000 });
test.use({
	viewport: { width: 1440, height: 900 },
	locale: "en-US",
	launchOptions: { args: ["--lang=en-US"] },
	actionTimeout: 10_000,
});

test("the first tab on a network writes, a second only reads, and an edit made in the first is read live in the second", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();

	// Act
	await first.editsCapacity({ to: 1700 });

	// Assert
	await first.confirmIsWriter();
	await second.confirmIsReader();
	await second.confirmShowsCapacity({ capacity: 1700 });
	await second.confirmShowsDraft({ changes: 1 });
});

async function aReaderOfADraft(dsl: Dsl) {
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensGenerators();
	await first.editsCapacity({ to: 1700 });
	await first.confirmCanAddComponents();
	await first.confirmCanSaveOrDiscard();
	await second.opensGenerators();
	await second.confirmIsReader();
	await second.confirmShowsDraft({ changes: 1 });
	return second;
}

test("a reader can select rows of the draft", async ({ page, request }) => {
	// Arrange
	const reader = await aReaderOfADraft(createDsl(page, request));

	// Assert
	await reader.confirmCanSelectRows();
});

test("a reader has no way to add a component", async ({ page, request }) => {
	// Arrange
	const reader = await aReaderOfADraft(createDsl(page, request));

	// Assert
	await reader.confirmCannotAddComponents();
});

test("a reader's cell does not open for editing", async ({ page, request }) => {
	// Arrange
	const reader = await aReaderOfADraft(createDsl(page, request));

	// Assert
	await reader.confirmCannotEditCapacity();
});

test("a reader of a draft has no way to save or discard it", async ({
	page,
	request,
}) => {
	// Arrange
	const reader = await aReaderOfADraft(createDsl(page, request));

	// Assert
	await reader.confirmCannotSaveOrDiscard();
});

test("a reader's Solve is disabled while the writer's is enabled", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensOverview();
	await second.opensOverview();
	await second.confirmIsReader();

	// Assert
	await first.confirmSolveIs("enabled");
	await second.confirmSolveIs("disabled");
});

test("a reader's Cancel solve is disabled while the writer's is enabled", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await dsl.network.hasRunningSolve();
	await first.opensOverview();
	await second.opensOverview();
	await second.confirmIsReader();

	// Assert
	await first.confirmCancelSolveIs("enabled");
	await second.confirmCancelSolveIs("disabled");
});

test("a reader's network name does not open for renaming", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensOverview();
	await second.opensOverview();
	await second.confirmIsReader();
	await first.confirmCanRenameNetwork();

	// Assert
	await second.confirmCannotRenameNetwork();
});

test("Take over swaps the roles, closes the old writer's open panel, and the new writer's edit joins the old one's in a stored draft", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second, third] = [
		dsl.tab("first"),
		dsl.tab("second"),
		dsl.tab("third"),
	];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();
	await first.editsCapacity({ to: 1700 });
	await second.confirmShowsCapacity({ capacity: 1700 });
	await second.confirmShowsDraft({ changes: 1 });
	await first.opensAddGeneratorPanel();

	// Act
	await second.takesOver();
	await second.editsCapacity({ generator: "Z2 gas", to: 950 });

	// Assert
	await second.confirmIsWriter();
	await first.confirmIsReader();
	await first.confirmAddGeneratorPanelClosed();
	await first.confirmCannotAddComponents();
	await third.opensGenerators();
	for (const each of [first, second, third]) {
		await each.confirmShowsDraft({ changes: 2 });
		await each.confirmShowsCapacity({ capacity: 1700 });
		await each.confirmShowsCapacity({ generator: "Z2 gas", capacity: 950 });
	}
});

test("Take over commits the writer's open cell editor, and the new writer and a fresh tab show what was typed", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second, third] = [
		dsl.tab("first"),
		dsl.tab("second"),
		dsl.tab("third"),
	];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();
	await second.confirmIsReader();
	await first.startsEditingCapacity({ to: 1700 });

	// Act
	await second.takesOver();

	// Assert
	await second.confirmIsWriter();
	await first.confirmIsReader();
	await third.opensGenerators();
	for (const each of [first, second, third]) {
		await each.confirmShowsDraft({ changes: 1 });
		await each.confirmShowsCapacity({ capacity: 1700 });
	}
});

test("a reader takes the lock back from the new writer and edits the other generator, and the demoted tab sees both edits", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();
	await second.takesOver();
	await second.editsCapacity({ to: 1800 });

	// Act
	await first.takesOver();
	await first.editsCapacity({ generator: "Z2 gas", to: 950 });

	// Assert
	await first.confirmIsWriter();
	await second.confirmIsReader();
	for (const each of [first, second]) {
		await each.confirmShowsDraft({ changes: 2 });
		await each.confirmShowsCapacity({ capacity: 1800 });
		await each.confirmShowsCapacity({ generator: "Z2 gas", capacity: 950 });
	}
});

// The design allows offering the lock to the waiting reader; this pins the take.
test("closing the writer's tab frees the lock, and the waiting visible reader takes it with the settled edit", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second, third] = [
		dsl.tab("first"),
		dsl.tab("second"),
		dsl.tab("third"),
	];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();
	await first.editsCapacity({ to: 1700 });
	await second.confirmIsReader();
	await second.confirmShowsCapacity({ capacity: 1700 });
	await second.confirmShowsDraft({ changes: 1 });

	// Act
	await first.closes();
	await second.confirmIsWriter();
	await second.editsCapacity({ generator: "Z2 gas", to: 950 });

	// Assert
	await third.opensGenerators();
	for (const each of [second, third]) {
		await each.confirmShowsDraft({ changes: 2 });
		await each.confirmShowsCapacity({ capacity: 1700 });
		await each.confirmShowsCapacity({ generator: "Z2 gas", capacity: 950 });
	}
});

test("the writer reloading with another tab hidden gets the lock back, and the hidden tab takes it once the writer closes and the tab is shown", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();
	await first.editsCapacity({ to: 1700 });
	await second.confirmIsReader();
	await second.hides();

	// Act
	await first.reloads();

	// Assert
	await first.confirmIsWriter();
	await second.confirmIsReader();

	// Act
	await first.closes();
	await second.shows();

	// Assert
	await second.confirmIsWriter();
	await second.confirmShowsCapacity({ capacity: 1700 });
});

test("a save in the writer is followed by every reader, which show the new version and its capacity, not the cleared draft as stale", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second, third] = [
		dsl.tab("first"),
		dsl.tab("second"),
		dsl.tab("third"),
	];
	const readers = [second, third];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();
	await third.opensGenerators();
	await first.editsCapacity({ to: 1700 });
	for (const each of readers) {
		await each.confirmShowsDraft({ changes: 1 });
		await each.confirmShowsCapacity({ capacity: 1700 });
	}

	// Act
	await first.savesVersion();

	// Assert
	for (const each of readers) {
		await each.confirmShowsSavedVersion({ afterSaves: 1 });
		await each.confirmShowsCapacity({ capacity: 1700 });
		await each.confirmIsReader();
	}
	await first.confirmIsWriter();
	for (const each of [first, second, third])
		await each.confirmNeverShowedStaleDraft();
	await dsl.network.confirmSavedVersions(1);
});

test("a rename in the writer is followed by its reader, and the draft moves to the new name without going stale", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second, third] = [
		dsl.tab("first"),
		dsl.tab("second"),
		dsl.tab("third"),
	];
	await dsl.network.exists();
	await first.opensGenerators();
	await first.editsCapacity({ to: 1700 });
	await first.opensOverview();
	await first.confirmIsWriter();
	await second.opensOverview();
	await second.confirmIsReader();
	await second.confirmShowsDraft({ changes: 1 });

	// Act
	await first.renamesNetwork({ to: "renamed" });

	// Assert
	await second.confirmShowsNetworkName("renamed");
	await second.confirmIsReader();
	await first.confirmIsWriter();
	await third.opensGenerators();
	await third.confirmShowsCapacity({ capacity: 1700 });
	for (const each of [first, second, third]) {
		await each.confirmShowsDraft({ changes: 1 });
		await each.confirmNeverShowedStaleDraft();
	}
	await first.confirmDraftMovedNotCopied();
});

// The design allows the taker to win over a rename; this pins the lapse.
test("a Take over made while the writer's rename is still in flight lapses once the rename lands, and a new click on the new name works", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensOverview();
	await second.opensOverview();
	await first.confirmIsWriter();
	await second.confirmIsReader();
	await first.holdsItsNextRename();
	await first.startsRenamingNetwork({ to: "renamed" });
	await second.startsTakingOver();
	await first.confirmAcknowledgedTakeOver();

	// Act
	await first.letsItsHeldWriteFinish();

	// Assert
	await first.confirmShowsNetworkName("renamed");
	await second.confirmShowsNetworkName("renamed");
	await second.confirmTakeOverSettled();
	await first.confirmIsWriter();
	await second.confirmIsReader();
	await second.takesOver();
	await second.confirmIsWriter();
	await first.confirmIsReader();
});

test("a Take over made while the writer's save is still in flight waits for the save, which lands in full", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensGenerators();
	await second.opensGenerators();
	await first.editsCapacity({ to: 1700 });
	await second.confirmShowsDraft({ changes: 1 });
	await first.holdsItsNextSave();
	await first.startsSavingVersion();
	await second.startsTakingOver();
	await first.confirmAcknowledgedTakeOver();
	await second.confirmIsReader();

	// Act
	await first.letsItsHeldWriteFinish();

	// Assert
	await second.confirmIsWriter();
	await first.confirmIsReader();
	await second.confirmShowsSavedVersion({ afterSaves: 1 });
	await first.confirmShowsSavedVersion({ afterSaves: 1 });
	await second.confirmShowsCapacity({ capacity: 1700 });
	await first.confirmShowsCapacity({ capacity: 1700 });
	await dsl.network.confirmSavedVersions(1);
	for (const each of [first, second]) await each.confirmNeverShowedStaleDraft();
});

test.describe("a year-long series", () => {
	test.describe.configure({ timeout: 120_000 });

	test("a reader follows the writer's fast typing, and the lag is recorded", async ({
		page,
		request,
	}) => {
		// Arrange
		const dsl = createDsl(page, request);
		const [first, second] = [dsl.tab("first"), dsl.tab("second")];
		await dsl.network.existsWithAYearLongSeries();
		await first.opensSeries();
		await second.opensSeries();
		await first.confirmIsWriter();
		await second.confirmIsReader();
		await first.startsRecordingSeriesValues();
		await second.startsRecordingSeriesValues();

		// Act
		await first.typesARunOfSeriesValues();

		// Assert
		await second.confirmFollowedTheRunOfSeriesValues({
			writer: first,
			within: 10_000,
		});
	});
});
