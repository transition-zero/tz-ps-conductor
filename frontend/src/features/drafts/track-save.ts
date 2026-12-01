import type {
	ComponentBatch,
	SeriesPatch,
} from "@tz-ps-conductor/sdk/generated/model";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import type { Draft, EntryKey } from "@/features/drafts/draft";
import type { SeriesDraft } from "@/features/drafts/series-draft";
import type { BatchRefusal } from "@/features/drafts/utils";
import type { UsageEvents } from "@/features/product-tips/events";
import { problemSlug } from "@/features/product-tips/problem-slug";
import { track } from "@/features/product-tips/track";

const KINDS = ["components", "series", "constraints"] as const;

type SaveKind = (typeof KINDS)[number];

interface SaveParts {
	draft: Draft | undefined;
	series: SeriesDraft | undefined;
	constraints: Draft | undefined;
}

export const seriesWritten = (patch: SeriesPatch | undefined): number =>
	Object.values(patch ?? {}).reduce(
		(sum, attributes) =>
			sum +
			Object.values(attributes).reduce(
				(inner, components) => inner + Object.keys(components).length,
				0,
			),
		0,
	);

/** `sources[n]` is the entry operation n came from, so a rename that also patches the component counts once. */
export function trackVersionSaved({
	batch,
	sources,
	series,
	seriesTypes,
	constraints,
}: {
	batch: ComponentBatch;
	sources: readonly EntryKey[];
	series: number;
	seriesTypes: readonly string[];
	constraints: number;
}) {
	const counted = {
		create: new Set<string>(),
		update: new Set<string>(),
		delete: new Set<string>(),
	};
	batch.operations.forEach(({ op }, index) => {
		const source = sources[index];
		counted[op].add(JSON.stringify([source?.type, source?.name]));
	});
	track("version_saved", {
		components_added: counted.create.size,
		components_edited: counted.update.size,
		components_deleted: counted.delete.size,
		component_types: new Set([
			...batch.operations.map(({ type }) => type),
			...seriesTypes,
		]).size,
		series_changed: series,
		constraints,
	});
}

export function trackSheetImportSaved(changed: readonly { type: string }[]) {
	track("version_saved", {
		components_added: 0,
		components_edited: 0,
		components_deleted: 0,
		component_types: new Set(changed.map(({ type }) => type)).size,
		series_changed: changed.length,
		constraints: 0,
	});
}

export function sentKinds(parts: SaveParts): SaveKind[] {
	return KINDS.filter(
		(kind) => (kind === "components" ? parts.draft : parts[kind]) !== undefined,
	);
}

export function trackSaveRefused(kinds: readonly SaveKind[], reason: string) {
	const what = KINDS.filter((kind) => kinds.includes(kind)).join(",");
	if (what === "") return;
	track("version_save_refused", {
		what: what as UsageEvents["version_save_refused"]["what"],
		reason,
	});
}

/** The kinds the server refused cells of; every kind sent when it names none. */
export function refusedKinds(
	refusals: readonly BatchRefusal[],
	parts: SaveParts,
): SaveKind[] {
	const named = new Set<SaveKind>(
		refusals.map((each) =>
			each.entry.type === CUSTOM_CONSTRAINTS
				? "constraints"
				: each.part === "series"
					? "series"
					: "components",
		),
	);
	if (named.size === 0) return sentKinds(parts);
	return KINDS.filter((kind) => named.has(kind));
}

export const refusalReason = (type: unknown) => problemSlug(type) ?? "refused";
