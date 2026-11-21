import type { QueryClient } from "@tanstack/react-query";
import type {
	ComponentBody,
	ExtendedFloat,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	incomingFields,
	loadRenameScope,
} from "@/features/components/utils";
import {
	type AtVersion,
	canKeepName,
	entryId,
	planRebase,
	type Rebase,
	type RebaseItem,
	seriesId,
} from "@/features/drafts/rebase";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	changedSeries,
	matchAxis,
} from "@/features/drafts/series-draft";
import { readAttributeSeries } from "@/features/drafts/series-read";
import { isApiNotFound, isClientError } from "@/lib/errors";
import { own } from "@/lib/own";

type Place = { project: string; name: string };

// The rows read again after a version retired under the read: on storage that keeps
// one version, a newer save retires the one just read.
const READS = 3;

// Attributes read at once; each reads two versions, so twice this many requests are in
// flight, each a large read.
const ATTRIBUTES_IN_FLIGHT = 2;

const sameValues = (
	a: readonly ExtendedFloat[],
	b: readonly ExtendedFloat[],
): boolean =>
	a.length === b.length &&
	a.every((value, index) => Object.is(value, b[index]));

// Reads only the edited series of saved components the target still holds, each at
// the series part's base and at the target. A base the server no longer holds, as on
// storage that keeps one version, leaves every series uncompared, and the axis
// matched against the draft's stored fingerprint.
async function readSeriesAt(
	queryClient: QueryClient,
	{ project, name }: Place,
	record: DraftRecord,
	target: string,
	targetAxis: readonly string[],
	components: ReadonlyMap<string, readonly ComponentBody[]>,
): Promise<AtVersion["series"]> {
	const edited = changedSeries(seriesPart(record));
	if (edited.length === 0) {
		return undefined;
	}
	const changed = new Map<string, boolean>();
	const base = record.seriesBaseVersion ?? record.baseVersion;
	const atBase = await queryClient
		.fetchQuery(getGetNetworkQueryOptions(project, name, { version: base }))
		.catch((error: unknown) => {
			if (isClientError(error)) return undefined;
			throw error;
		});
	if (atBase === undefined) {
		return {
			axis: matchAxis(record.seriesBaseAxis, axisFingerprint(targetAxis)),
			changed,
		};
	}
	const baseAxis = atBase.timesteps ?? [];
	if (
		baseAxis.length !== targetAxis.length ||
		baseAxis.some((label, index) => label !== targetAxis[index])
	) {
		return { axis: "changed", changed };
	}
	const created = new Set(
		record.entries.flatMap((entry) =>
			entry.op === "create" ? [entryId(entry)] : [],
		),
	);
	const groups = new Map<
		string,
		{ type: string; attribute: string; names: string[] }
	>();
	const heldNames = new Map<string, Set<string>>();
	const held = (type: string) => {
		const names =
			heldNames.get(type) ??
			new Set((components.get(type) ?? []).map((body) => body.name));
		heldNames.set(type, names);
		return names;
	};
	for (const { type, attribute, component } of edited) {
		if (
			!held(type).has(component) ||
			created.has(entryId({ type, name: component }))
		) {
			continue;
		}
		const id = JSON.stringify([type, attribute]);
		const group = groups.get(id) ?? { type, attribute, names: [] };
		group.names.push(component);
		groups.set(id, group);
	}
	const baseName = (type: string, component: string) =>
		own(own(record.seriesBaseNames, type), component) ?? component;
	const pending = [...groups.values()];
	const readGroup = async ({
		type,
		attribute,
		names,
	}: (typeof pending)[number]) => {
		const read = (version: string, components: readonly string[]) =>
			readAttributeSeries(
				{ project, network: name, type, attribute, components, version },
				targetAxis.length,
			);
		// Left uncompared: each series is then flagged as one that could not be.
		const uncompared = (error: unknown) => {
			if (isClientError(error)) return undefined;
			throw error;
		};
		const [before, after] = await Promise.all([
			read(
				base,
				names.map((each) => baseName(type, each)),
			).catch(uncompared),
			// A target retired under the read plans again on the version after it.
			read(target, names).catch((error: unknown) => {
				if (isApiNotFound(error)) throw error;
				return uncompared(error);
			}),
		]);
		if (before === undefined || after === undefined) return;
		for (const component of names) {
			const was = own(before.series, baseName(type, component));
			const now = own(after.series, component);
			changed.set(
				seriesId({ type, attribute, component }),
				!(was === undefined && now === undefined) &&
					!(was !== undefined && now !== undefined && sameValues(was, now)),
			);
		}
	};
	let next = 0;
	const worker = async () => {
		while (next < pending.length) {
			const group = pending[next];
			next += 1;
			if (group !== undefined) await readGroup(group);
		}
	};
	await Promise.all(
		Array.from({ length: ATTRIBUTES_IN_FLIGHT }, () => worker()),
	);
	return { axis: "same", changed };
}

// Reads the network afresh, then every type the draft touches at that version, so the
// plan never pairs one version's rows with another's.
export async function readRebase(
	queryClient: QueryClient,
	place: Place,
	record: DraftRecord,
): Promise<Rebase> {
	const { project, name } = place;
	const types = [
		...new Set([
			...record.entries.map((entry) => entry.type),
			...Object.keys(record.series),
			...Object.keys(record.values ?? {}),
		]),
	];
	for (let read = 1; ; read += 1) {
		const network = await queryClient.fetchQuery({
			...getGetNetworkQueryOptions(project, name),
			staleTime: 0,
		});
		const target = network.version_id ?? record.baseVersion;
		const timesteps = network.timesteps ?? [];
		try {
			const pages = await Promise.all(
				types.map(async (type): Promise<[string, ComponentBody[]]> => {
					const page = await queryClient.fetchQuery(
						componentRowsQueryOptions(project, name, type, target),
					);
					return [type, page.items];
				}),
			);
			const components = new Map(pages);
			const series = await readSeriesAt(
				queryClient,
				place,
				record,
				target,
				timesteps,
				components,
			);
			const rebase = planRebase(record, {
				target,
				axis: axisFingerprint(timesteps),
				components,
				...(series === undefined ? {} : { series }),
			});
			return {
				...rebase,
				items: await withRenameScopes(
					queryClient,
					{ ...place, framework: network.framework },
					record,
					target,
					rebase.items,
				),
			};
		} catch (error) {
			if (read >= READS || !isApiNotFound(error)) throw error;
		}
	}
}

// Keeping a taken rename's old name rewrites the draft's references to it, as a
// Revert of the name does, against the components the target holds.
async function withRenameScopes(
	queryClient: QueryClient,
	place: Place & { framework: string },
	record: DraftRecord,
	target: string,
	items: RebaseItem[],
): Promise<RebaseItem[]> {
	if (!items.some(canKeepName)) return items;
	const { framework } = place;
	const types = await queryClient.ensureQueryData(
		getListFrameworkComponentTypesQueryOptions(framework),
	);
	const tokens = new Map(
		types.items.map((each) => [each.component_type, each.url_token]),
	);
	return Promise.all(
		items.map(async (item) => {
			if (!canKeepName(item)) return item;
			const description = await queryClient.ensureQueryData(
				componentTypeQueryOptions(framework, item.entry.type),
			);
			const { scope } = await loadRenameScope(
				queryClient,
				place,
				description.component_type,
				incomingFields(description.referenced_by, tokens),
				{ baseVersion: target, entries: record.entries },
				item.entry,
			);
			return { ...item, scope };
		}),
	);
}
