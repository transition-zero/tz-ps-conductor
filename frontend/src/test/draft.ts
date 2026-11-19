import {
	DRAFT_STORE,
	draftKey,
	readDraft,
} from "#/features/components/draft/store";
import { storeInIndexedDb } from "./indexed-db";

type Place = { project?: string; network?: string };
type Stored = Place & {
	baseVersion?: string;
	series?: unknown;
	seriesBaseVersion?: string;
};

// As a page that was open before would have left it.
export function storeDraft(
	entries: unknown[],
	{
		project = "Iberia 2035",
		network = "iberia-base",
		baseVersion = "v-8",
		series = {},
		seriesBaseVersion,
		stamp,
	}: Stored & { stamp?: string } = {},
) {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey(project, network), {
		baseVersion,
		entries,
		series,
		...(seriesBaseVersion === undefined ? {} : { seriesBaseVersion }),
		...(stamp === undefined ? {} : { stamp }),
	});
}

// As another tab writes it, and tells this one.
export function storeDraftFromAnotherTab(
	entries: unknown[],
	place: Stored = {},
) {
	storeDraft(entries, { ...place, stamp: crypto.randomUUID() });
	tellOtherTabs(place);
}

// As another tab's Save or Discard leaves it.
export function clearDraftFromAnotherTab({
	project = "Iberia 2035",
	network = "iberia-base",
}: Place = {}) {
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey(project, network),
		undefined,
	);
	tellOtherTabs({ project, network });
}

function tellOtherTabs({
	project = "Iberia 2035",
	network = "iberia-base",
}: Place) {
	const channel = new BroadcastChannel("conductor.drafts");
	channel.postMessage(draftKey(project, network));
	channel.close();
}

// The component draft this tab holds, as plain JSON.
export function storedDraft({
	project = "Iberia 2035",
	network = "iberia-base",
}: Place = {}) {
	const draft = readDraft(project, network);
	return draft === undefined ? null : JSON.parse(JSON.stringify(draft));
}
