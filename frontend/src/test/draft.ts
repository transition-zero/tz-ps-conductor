import { draftKey } from "#/features/components/draft/store";

type Place = { project?: string; network?: string };

export function storeDraft(
	entries: unknown[],
	{
		project = "Iberia 2035",
		network = "iberia-base",
		baseVersion = "v-8",
	}: Place & { baseVersion?: string } = {},
) {
	localStorage.setItem(
		draftKey(project, network),
		JSON.stringify({ baseVersion, entries }),
	);
}

export function storedDraft({
	project = "Iberia 2035",
	network = "iberia-base",
}: Place = {}) {
	const raw = localStorage.getItem(draftKey(project, network));
	return raw === null ? null : JSON.parse(raw);
}
