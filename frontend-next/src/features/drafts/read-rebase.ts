import type { QueryClient } from "@tanstack/react-query";
import type {
	ComponentBody,
	ComponentPage,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	incomingFields,
	loadRenameScope,
	referenceRowsQueryOptions,
	typedFields,
} from "@/features/components/utils";
import {
	currentName,
	type Draft,
	type IncomingField,
	type RenameScope,
} from "@/features/drafts/draft";
import {
	entryId,
	planRebase,
	type Rebase,
	untypedReferences,
} from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { axisFingerprint } from "@/features/drafts/series-draft";
import { isApiNotFound } from "@/lib/errors";

type Place = { project: string; name: string };

// The rows read again after a version retired under the read: on storage that keeps
// one version, a newer save retires the one just read.
const READS = 3;

// For reads through the cache, which are not aborted: each settled before a failure
// is thrown, so none outlives the attempt. A failure other than a 404 is thrown ahead
// of a 404, so the read again on a retired version never hides it.
async function settledAll<T>(reads: readonly Promise<T>[]): Promise<T[]> {
	const settled = await Promise.allSettled(reads);
	const failures = settled.flatMap((each) =>
		each.status === "rejected" ? [each.reason] : [],
	);
	if (failures.length > 0) {
		throw failures.find((reason) => !isApiNotFound(reason)) ?? failures[0];
	}
	return settled.map((each) => (each as PromiseFulfilledResult<T>).value);
}

// Reads the network afresh, then every type the draft touches at that version, so the
// plan never pairs one version's rows with another's.
export async function readRebase(
	queryClient: QueryClient,
	place: Place,
	record: DraftRecord,
): Promise<Rebase> {
	const { project, name } = place;
	for (let read = 1; ; read += 1) {
		const network = await queryClient.fetchQuery({
			...getGetNetworkQueryOptions(project, name),
			staleTime: 0,
		});
		const target = network.version_id ?? record.baseVersion;
		const types = [...new Set(record.entries.map((entry) => entry.type))];
		const updated = [
			...new Set(
				record.entries
					.filter((entry) => entry.op === "update")
					.map((entry) => entry.type),
			),
		];
		try {
			const pageReads = types.map(
				async (type): Promise<[string, ComponentBody[]]> => {
					const { page } = await rowsAt(queryClient, place, type, target);
					return [type, page.items];
				},
			);
			const typeReads = updated.map(async (type) => {
				const description = await queryClient.ensureQueryData(
					componentTypeQueryOptions(network.framework, type),
				);
				return {
					type,
					fields: typedFields(description, type),
					componentType: description.component_type,
				};
			});
			await settledAll<unknown>([...pageReads, ...typeReads]);
			const pages = await Promise.all(pageReads);
			const typed = await Promise.all(typeReads);
			const components = new Map(pages);
			const typedFieldsOf = new Map(
				typed.map(({ type, fields }) => [type, fields]),
			);
			return planRebase(record, {
				target,
				axis: axisFingerprint(network.timesteps ?? []),
				components,
				typed: typedFieldsOf,
				componentTypes: new Map(
					typed.map(({ type, componentType }) => [type, componentType]),
				),
				scopes: await renameScopes(
					queryClient,
					{ ...place, framework: network.framework },
					{ baseVersion: target, entries: record.entries },
					components,
				),
				drafted: await rowsDraftedOn(
					queryClient,
					place,
					record,
					typedFieldsOf,
					target,
				),
			});
		} catch (error) {
			if (read >= READS || !isApiNotFound(error)) throw error;
		}
	}
}

// The rows of `type` at `version`, without the results where they cannot be read.
export async function rowsAt(
	queryClient: QueryClient,
	{ project, name }: Place,
	type: string,
	version: string,
): Promise<{ page: ComponentPage; results: boolean }> {
	try {
		const page = await queryClient.fetchQuery(
			componentRowsQueryOptions(project, name, type, version),
		);
		return { page, results: true };
	} catch (error) {
		if (isApiNotFound(error)) throw error;
		const page = await queryClient.fetchQuery(
			referenceRowsQueryOptions(project, name, type, version),
		);
		return { page, results: false };
	}
}

// The rows, at the draft's base version, of each type an update sets a typed
// reference of without its type field, which say the type the reference was drafted
// to name. None of a type whose rows storage no longer keeps at that version.
async function rowsDraftedOn(
	queryClient: QueryClient,
	{ project, name }: Place,
	record: DraftRecord,
	typed: ReadonlyMap<string, readonly IncomingField[]>,
	target: string,
): Promise<Map<string, ComponentBody[]>> {
	if (record.baseVersion === target) return new Map();
	const types = new Set(
		record.entries.flatMap((entry) =>
			entry.op === "update" &&
			untypedReferences(entry, typed.get(entry.type) ?? []).length > 0
				? [entry.type]
				: [],
		),
	);
	const pages = await Promise.all(
		[...types].map(async (type): Promise<[string, ComponentBody[]][]> => {
			try {
				const page = await queryClient.ensureQueryData(
					referenceRowsQueryOptions(project, name, type, record.baseVersion),
				);
				return [[type, page.items]];
			} catch (error) {
				if (isApiNotFound(error)) return [];
				throw error;
			}
		}),
	);
	return new Map(pages.flat());
}

// What can name each component a rename or create of the draft gives a name the target
// holds, or a rename from a component the target removed. Saved components are the
// target's of every type the draft touches: the planned entries, less what the target
// already holds, may need any of them.
async function renameScopes(
	queryClient: QueryClient,
	place: Place & { framework: string },
	draft: Draft,
	components: ReadonlyMap<string, readonly ComponentBody[]>,
): Promise<Map<string, RenameScope>> {
	const saved = new Map(
		[...components].map(([type, bodies]) => [
			type,
			new Map(bodies.map((body) => [body.name, body])),
		]),
	);
	const savedOf = (type: string, component: string) =>
		saved.get(type)?.get(component);
	const holds = (type: string, component: string) =>
		savedOf(type, component) !== undefined;
	const scoped = draft.entries.filter((entry) =>
		entry.op === "create"
			? holds(entry.type, entry.name)
			: entry.op === "update" &&
				currentName(entry) !== entry.name &&
				(holds(entry.type, currentName(entry)) ||
					!holds(entry.type, entry.name)),
	);
	if (scoped.length === 0) return new Map();
	const { framework } = place;
	const types = await queryClient.ensureQueryData(
		getListFrameworkComponentTypesQueryOptions(framework),
	);
	const tokens = new Map(
		types.items.map((each) => [each.component_type, each.url_token]),
	);
	return new Map(
		await settledAll(
			scoped.map(async (entry): Promise<[string, RenameScope]> => {
				const description = await queryClient.ensureQueryData(
					componentTypeQueryOptions(framework, entry.type),
				);
				const { scope } = await loadRenameScope(
					queryClient,
					place,
					description.component_type,
					incomingFields(description.referenced_by, tokens),
					draft,
					entry,
				);
				return [entryId(entry), { ...scope, savedOf }];
			}),
		),
	);
}
