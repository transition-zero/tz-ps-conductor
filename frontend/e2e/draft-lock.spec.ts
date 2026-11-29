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

const HOURS_IN_A_YEAR = 8_760;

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
	await second.opensGenerators();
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

	// Assert
	await second.confirmCannotRenameNetwork();
});

test("Take over swaps the roles, closes the old writer's open panel and keeps its settled edit", async ({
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
	await first.opensAddGeneratorPanel();

	// Act
	await second.takesOver();

	// Assert
	await second.confirmIsWriter();
	await first.confirmIsReader();
	await first.confirmAddGeneratorPanelClosed();
	await second.confirmShowsCapacity({ capacity: 1700 });
	await first.confirmShowsCapacity({ capacity: 1700 });
	await first.confirmCannotAddComponents();
});

test("a reader takes the lock back from the new writer, and the roles swap again", async ({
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

	// Assert
	await first.confirmIsWriter();
	await second.confirmIsReader();
	await first.confirmShowsCapacity({ capacity: 1800 });
});

// Pins today's behaviour: a reader that is waiting takes the lock the moment its writer
// goes, with no offer. Change this journey if a reader should be asked first.
test("closing the writer's tab frees the lock, and the waiting reader takes it", async ({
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

	// Act
	await first.closes();

	// Assert
	await second.confirmIsWriter();
	await second.confirmShowsCapacity({ capacity: 1700 });
	await second.editsCapacity({ to: 1900 });
	await second.confirmShowsDraft({ changes: 1 });
});

test("a save in the writer is followed by every reader, which show the new version, not the cleared draft as stale", async ({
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
	await third.opensOverview();
	await first.editsCapacity({ to: 1700 });
	await second.confirmShowsDraft({ changes: 1 });

	// Act
	await first.savesVersion();

	// Assert
	await second.confirmShowsSavedVersion({ afterSaves: 1 });
	await third.confirmShowsSavedVersion({ afterSaves: 1 });
	await second.confirmIsReader();
	await third.confirmIsReader();
	await first.confirmIsWriter();
	for (const each of [first, second, third])
		await each.confirmNeverShowedStaleDraft();
	await dsl.network.confirmSavedVersions(1);
});

test("a rename in the writer is followed by its reader, which stays a reader of the new name", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensOverview();
	await second.opensOverview();

	// Act
	await first.renamesNetwork({ to: "renamed" });

	// Assert
	await second.confirmShowsNetworkName("renamed");
	await second.confirmIsReader();
	await first.confirmIsWriter();
});

// Pins today's behaviour: a Take over of the old name lapses once the rename lands, and
// the taker has to take over again. Change this journey if the taker should win.
test("a Take over made while the writer's rename is still in flight lapses once the rename lands, leaving the taker a reader of the new name", async ({
	page,
	request,
}) => {
	// Arrange
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	await dsl.network.exists();
	await first.opensOverview();
	await second.opensOverview();
	await first.holdsItsNextWrite();
	await first.startsRenamingNetwork({ to: "renamed" });
	await second.startsTakingOver();

	// Act
	await first.letsItsHeldWriteFinish();

	// Assert
	await first.confirmShowsNetworkName("renamed");
	await second.confirmShowsNetworkName("renamed");
	await first.confirmIsWriter();
	await second.confirmIsReader();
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
	await first.holdsItsNextWrite();
	await first.startsSavingVersion();

	// Act
	await second.startsTakingOver();
	await first.letsItsHeldWriteFinish();

	// Assert
	await second.confirmIsWriter();
	await first.confirmIsReader();
	await second.confirmShowsSavedVersion({ afterSaves: 1 });
	await first.confirmShowsSavedVersion({ afterSaves: 1 });
	await first.confirmShowsCapacity({ capacity: 1700 });
	await dsl.network.confirmSavedVersions(1);
	for (const each of [first, second]) await each.confirmNeverShowedStaleDraft();
});

test("a reader of a year-long series follows the writer's fast typing, and the lag is recorded", async ({
	page,
	request,
}) => {
	// Arrange
	test.setTimeout(120_000);
	const dsl = createDsl(page, request);
	const [first, second] = [dsl.tab("first"), dsl.tab("second")];
	const wind = Array.from(
		{ length: HOURS_IN_A_YEAR },
		(_, at) => (at % 100) / 100,
	);
	await dsl.network.exists({
		timesteps: HOURS_IN_A_YEAR,
		generators: [{ name: "Z1 wind", capacity: 900, series: wind }],
	});
	await first.opensSeries();
	await second.opensSeries();
	await first.confirmIsWriter();
	await second.confirmIsReader();
	await first.startsRecordingSeriesValues();
	await second.startsRecordingSeriesValues();
	const typed = Array.from({ length: 15 }, (_, at) => (51 + at) / 100);

	// Act
	await first.typesSeriesValues(typed);

	// Assert
	const refresh = await second.confirmFollowedSeriesValues({
		writer: first,
		values: typed,
		within: 10_000,
	});
	const note = `typed ${typed.length} values on ${HOURS_IN_A_YEAR} steps in ${refresh.typingMs} ms; the reader lagged ${refresh.medianLagMs} ms at the median and ${refresh.worstLagMs} ms at worst`;
	test.info().annotations.push({ type: "reader refresh", description: note });
	console.log(note);
});
