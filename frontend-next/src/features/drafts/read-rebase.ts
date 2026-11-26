import type {
	QueryClient,
	QueryFunction,
	QueryKey,
} from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type {
	ComponentBody,
	ComponentPage,
	ComponentTypeDescription,
	ExtendedFloat,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	incomingFields,
	loadRenameScope,
	referenceRowsQueryOptions,
	typedFields,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	currentName,
	type DeleteEntry,
	type Draft,
	type EntryKey,
	type IncomingField,
	type RenameScope,
} from "@/features/drafts/draft";
import {
	type AtVersion,
	choosableOntoHeld,
	entryId,
	landingCascades,
	landingDeletes,
	planRebase,
	type Rebase,
	type ReferenceFields,
	seriesDeleted,
	seriesId,
	untypedReferences,
} from "@/features/drafts/rebase";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	changedSeries,
	matchAxis,
} from "@/features/drafts/series-draft";
import {
	readAttributeSeries,
	readsInWindows,
	seriesDiffers,
	seriesParts,
} from "@/features/drafts/series-read";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { own } from "@/lib/own";

type Place = { project: string; name: string };

const NO_REFERENCES: RenameScope = {
	incoming: [],
	componentType: "",
	savedOf: () => undefined,
};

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
	a.length === b.length && a.every((value, index) => value === b[index]);

// What the server will not read at a base: a version it no longer holds (404, 410), one
// it will not process (422), or one stored by a model this deployment cannot read, as a
// draft kept across an app update can be. Any other status, such as 401, 429 or a 500,
// is a failure of the read, not an answer about the base.
const unreadableBase = (error: unknown) =>
	error instanceof ApiError &&
	(error.status === 404 ||
		error.status === 410 ||
		error.status === 422 ||
		(error.status === 500 &&
			problemOf(error)?.type === "/problems/stored-network-unreadable"));

// Both settled before either's failure is thrown, so no read outlives the plan. A
// failure other than a 404 is thrown ahead of a 404, as `settledAll` does.
async function both<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
	const [first, second] = await Promise.allSettled([a, b]);
	if (first.status === "fulfilled" && second.status === "fulfilled") {
		return [first.value, second.value];
	}
	const failures = [first, second].flatMap((each) =>
		each.status === "rejected" ? [each.reason] : [],
	);
	throw failures.find((reason) => !isApiNotFound(reason)) ?? failures[0];
}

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

// Not through a cached query: a cancelled read would fail every reader that joined it,
// and the production retry policy would retry the cancelled read.
async function readFresh<T>(
	queryClient: QueryClient,
	options: { queryKey: QueryKey; queryFn?: unknown },
	signal: AbortSignal | undefined,
): Promise<T> {
	signal?.throwIfAborted();
	const read = options.queryFn as QueryFunction<T>;
	const data = await read({
		client: queryClient,
		queryKey: options.queryKey,
		signal: signal ?? new AbortController().signal,
		meta: undefined,
	});
	signal?.throwIfAborted();
	return data;
}

// A page of rows at a fixed version never changes, so one already cached is used.
async function readRows(
	queryClient: QueryClient,
	options: { queryKey: QueryKey; queryFn?: unknown },
	signal: AbortSignal | undefined,
): Promise<ComponentPage> {
	const cached = queryClient.getQueryData<ComponentPage>(options.queryKey);
	if (cached !== undefined) return cached;
	const page = await readFresh<ComponentPage>(queryClient, options, signal);
	queryClient.setQueryData(options.queryKey, page);
	return page;
}

// Every read settled before the first failure is thrown, the others aborted at it, so
// none outlives the attempt.
async function readAll<T, R>(
	items: readonly T[],
	read: (item: T, signal: AbortSignal) => Promise<R>,
	signal: AbortSignal | undefined,
): Promise<R[]> {
	const stop = new AbortController();
	const abort = () => stop.abort(signal?.reason);
	signal?.addEventListener("abort", abort);
	let failure: { error: unknown } | undefined;
	try {
		const settled = await Promise.allSettled(
			items.map((item) =>
				read(item, stop.signal).catch((error: unknown) => {
					failure ??= { error };
					stop.abort();
					throw error;
				}),
			),
		);
		if (failure !== undefined) throw failure.error;
		return settled.flatMap((each) =>
			each.status === "fulfilled" ? [each.value] : [],
		);
	} finally {
		signal?.removeEventListener("abort", abort);
	}
}

// Reads only the edited series of saved components the target still holds, at the
// series part's base and at the target in the same parts, keeping of each part only
// whether each series differs. A base the server will not read leaves every series
// uncompared, and the axis matched against the draft's stored fingerprint, unless the
// base network was read and matched label by label. Nothing is read where the draft
// deletes each edited series' component itself, which drops its edits whatever the
// axis. The first failure stops every read before it is thrown.
async function readSeriesAt(
	{ project, name }: Place,
	record: DraftRecord,
	target: string,
	targetAxis: readonly string[],
	components: ReadonlyMap<string, readonly ComponentBody[]>,
	deleted: (key: EntryKey) => "own" | "cascade" | undefined,
	signal: AbortSignal | undefined,
): Promise<AtVersion["series"]> {
	// A removal holds no value to compare, so it reads nothing.
	const edited = changedSeries(seriesPart(record)).filter(
		(each) => !each.removed,
	);
	if (
		edited.every(
			({ type, component }) => deleted({ type, name: component }) === "own",
		)
	) {
		return undefined;
	}
	const changed = new Map<string, boolean>();
	const base = record.seriesBaseVersion ?? record.baseVersion;
	if (base === target) {
		for (const key of edited) changed.set(seriesId(key), false);
		return { axis: "same", changed };
	}
	signal?.throwIfAborted();
	const atBase = await getNetwork(
		project,
		name,
		{ version: base },
		signal === undefined ? undefined : { signal },
	).catch((error: unknown) => {
		if (unreadableBase(error)) return undefined;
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
			created.has(entryId({ type, name: component })) ||
			deleted({ type, name: component }) !== undefined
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
	const stop = new AbortController();
	const abort = () => stop.abort(signal?.reason);
	signal?.addEventListener("abort", abort);
	if (signal?.aborted) abort();
	const pending = [...groups.values()];
	let failure: { error: unknown } | undefined;
	let baseGone = false;
	const fail = (error: unknown): never => {
		failure ??= { error };
		stop.abort();
		throw error;
	};
	const readGroup = async ({
		type,
		attribute,
		names,
	}: (typeof pending)[number]) => {
		const read = (version: string, components: readonly string[]) =>
			readAttributeSeries(
				{ project, network: name, type, attribute, components, version },
				targetAxis.length,
				stop.signal,
			);
		const pairs = names.map((now) => ({ was: baseName(type, now), now }));
		const parts = seriesParts(pairs, targetAxis.length, ({ was, now }) => [
			was,
			now,
		]);
		for (const part of parts) {
			if (stop.signal.aborted || baseGone) return;
			const [only] = part;
			if (only !== undefined && readsInWindows(targetAxis.length)) {
				const differs = await seriesDiffers(
					{ project, network: name, type, attribute },
					{ version: base, component: only.was },
					{ version: target, component: only.now },
					targetAxis.length,
					unreadableBase,
					stop.signal,
				).catch(fail);
				if (differs === undefined) {
					baseGone = true;
					return;
				}
				changed.set(
					seriesId({ type, attribute, component: only.now }),
					differs,
				);
				continue;
			}
			const [before, after] = await both(
				read(
					base,
					part.map((pair) => pair.was),
				).catch((error: unknown) => {
					if (unreadableBase(error)) return undefined;
					return fail(error);
				}),
				read(
					target,
					part.map((pair) => pair.now),
				).catch(fail),
			);
			if (before === undefined) {
				baseGone = true;
				return;
			}
			for (const { was: baseKey, now: component } of part) {
				const was = own(before.series, baseKey);
				const now = own(after.series, component);
				changed.set(
					seriesId({ type, attribute, component }),
					!(was === undefined && now === undefined) &&
						!(was !== undefined && now !== undefined && sameValues(was, now)),
				);
			}
		}
	};
	let next = 0;
	const worker = async () => {
		while (!stop.signal.aborted && !baseGone && next < pending.length) {
			const group = pending[next];
			next += 1;
			if (group === undefined) continue;
			try {
				await readGroup(group);
			} catch (error) {
				failure ??= { error };
				stop.abort();
			}
		}
	};
	try {
		await Promise.all(
			Array.from({ length: ATTRIBUTES_IN_FLIGHT }, () => worker()),
		);
	} finally {
		signal?.removeEventListener("abort", abort);
	}
	if (failure !== undefined) throw failure.error;
	signal?.throwIfAborted();
	if (baseGone) return { axis: "same", changed: new Map() };
	return { axis: "same", changed };
}

// Reads the network afresh, then every type the draft touches at that version, so the
// plan never pairs one version's rows with another's.
export async function readRebase(
	queryClient: QueryClient,
	place: Place,
	record: DraftRecord,
	signal?: AbortSignal,
): Promise<Rebase> {
	const { project, name } = place;
	const types = [
		...new Set([
			...record.entries.map((entry) => entry.type),
			...Object.keys(record.series),
			...Object.keys(record.values ?? {}),
			...Object.keys(record.seriesRemoved ?? {}),
		]),
	];
	const entryTypes = new Set(record.entries.map((entry) => entry.type));
	const updated = [
		...new Set(
			record.entries
				.filter((entry) => entry.op === "update")
				.map((entry) => entry.type),
		),
	];
	const networkKey = getGetNetworkQueryOptions(project, name).queryKey;
	for (let read = 1; ; read += 1) {
		const cachedAt = queryClient.getQueryState(networkKey)?.dataUpdatedAt;
		const network = await readFresh<Network>(
			queryClient,
			getGetNetworkQueryOptions(project, name),
			signal,
		);
		const target = network.version_id ?? record.baseVersion;
		const timesteps = network.timesteps ?? [];
		try {
			const [pages, typed] = await both(
				readAll(
					types,
					async (type, stop): Promise<[string, ComponentBody[]]> => {
						// An edited type's rows land in the grid with their results; a type
						// whose series alone are edited needs only its names.
						const page = entryTypes.has(type)
							? (await rowsAt(queryClient, place, type, target, stop)).page
							: await readRows(
									queryClient,
									referenceRowsQueryOptions(project, name, type, target),
									stop,
								);
						return [type, page.items];
					},
					signal,
				),
				settledAll(
					updated.map(async (type) => {
						const description = await queryClient.ensureQueryData(
							componentTypeQueryOptions(network.framework, type),
						);
						return {
							type,
							fields: typedFields(description, type),
							componentType: description.component_type,
						};
					}),
				),
			);
			signal?.throwIfAborted();
			const components = new Map(pages);
			// Custom constraints are planned as entries of their own type, read from the
			// network, which nothing names.
			const constraintEntries = record.constraints ?? [];
			if (constraintEntries.length > 0)
				components.set(
					CUSTOM_CONSTRAINTS,
					(network.constraints ?? []) as unknown as ComponentBody[],
				);
			const typedFieldsOf = new Map(
				typed.map(({ type, fields }) => [type, fields]),
			);
			const drafted = await rowsDraftedOn(
				queryClient,
				place,
				record,
				typedFieldsOf,
				target,
			);
			signal?.throwIfAborted();
			const { references, landing } = await readCascades(
				queryClient,
				{ ...place, framework: network.framework },
				record,
				target,
				{ components, typed: typedFieldsOf, drafted },
				signal,
			);
			signal?.throwIfAborted();
			const deleted = seriesDeleted(record, landing);
			const series = await readSeriesAt(
				place,
				record,
				target,
				timesteps,
				components,
				deleted,
				signal,
			);
			const rebase = planRebase(
				constraintEntries.length === 0
					? record
					: { ...record, entries: [...record.entries, ...constraintEntries] },
				{
					target,
					axis: axisFingerprint(timesteps),
					components,
					references,
					...(series === undefined ? {} : { series }),
					typed: typedFieldsOf,
					componentTypes: new Map(
						typed.map(({ type, componentType }) => [type, componentType]),
					),
					scopes: new Map([
						...(await renameScopes(
							queryClient,
							{ ...place, framework: network.framework },
							{ baseVersion: target, entries: record.entries },
							components,
						)),
						...constraintEntries.map(
							(entry) => [entryId(entry), NO_REFERENCES] as const,
						),
					]),
					drafted,
				},
				[
					...landing,
					...landingDeletes(
						{ entries: constraintEntries },
						{ components, references, typed: typedFieldsOf, drafted },
					),
				],
			);
			signal?.throwIfAborted();
			// A network cached since this read began may be newer than the plan's.
			if (queryClient.getQueryState(networkKey)?.dataUpdatedAt === cachedAt)
				queryClient.setQueryData(networkKey, network);
			return rebase;
		} catch (error) {
			if (read >= READS || !isApiNotFound(error) || signal?.aborted) {
				throw error;
			}
		}
	}
}

function requiredFields(
	description: ComponentTypeDescription,
	type: string,
): IncomingField[] {
	return [
		...description.fields.map(({ name, references }) => ({
			field: name,
			pattern: null,
			references,
		})),
		...description.port_families.map(({ name, pattern, references }) => ({
			field: name,
			pattern,
			references,
		})),
	].flatMap(({ field, pattern, references }) =>
		references?.kind === "component" && references.strength === "required"
			? [{ type, field, pattern, typeFromField: references.type_from_field }]
			: [],
	);
}

// For each cascade delete whose root the target holds, the rows at the target of every
// type whose required reference can name a component it takes, added to `components`,
// so the cascade is found in the target's rows. A type's referrers are read only once
// the cascade can take one of its components, whichever way each rename or create onto
// a taken name is chosen, so the cascade can be found again once the choices apply. The first
// pass also reads the types of the referrers the draft stored: one the rows do not
// hold counts as gone and stays taken. The descriptions come from the cache and are
// not aborted.
async function readCascades(
	queryClient: QueryClient,
	{ project, name, framework }: Place & { framework: string },
	record: DraftRecord,
	target: string,
	{
		components,
		typed,
		drafted,
	}: Pick<AtVersion, "typed" | "drafted"> & {
		components: Map<string, readonly ComponentBody[]>;
	},
	signal: AbortSignal | undefined,
): Promise<{ references: ReferenceFields; landing: DeleteEntry[] }> {
	const references = new Map<
		string,
		{ componentType: string; incoming: readonly IncomingField[] }
	>();
	const rows = { components, references, typed, drafted };
	let landing = landingDeletes(record, rows);
	const roots = landing.filter((entry) => entry.cascade);
	if (roots.length === 0) return { references, landing };
	const listed = await queryClient.ensureQueryData(
		getListFrameworkComponentTypesQueryOptions(framework),
	);
	const tokens = new Map(
		listed.items.map((each) => [each.component_type, each.url_token]),
	);
	const readDescription = (type: string) =>
		queryClient.ensureQueryData(componentTypeQueryOptions(framework, type));
	const eitherWay = choosableOntoHeld(record.entries, components);
	let pending = new Set(roots.map(({ type }) => type));
	let stored = new Set(
		roots.flatMap(({ referrers }) => referrers.map(({ type }) => type)),
	);
	while (pending.size > 0) {
		signal?.throwIfAborted();
		const described = await settledAll(
			[...pending].map(async (type) => ({
				type,
				description: await readDescription(type),
			})),
		);
		signal?.throwIfAborted();
		const holders = [
			...new Set(
				described.flatMap(({ description }) =>
					incomingFields(description.referenced_by, tokens).map(
						({ type }) => type,
					),
				),
			),
		];
		const declared = new Map(
			await settledAll(
				holders.map(
					async (type) =>
						[type, requiredFields(await readDescription(type), type)] as const,
				),
			),
		);
		for (const { type, description } of described) {
			references.set(type, {
				componentType: description.component_type,
				incoming: incomingFields(description.referenced_by, tokens).flatMap(
					(field) => {
						const required = declared
							.get(field.type)
							?.find(
								(each) =>
									each.field === field.field && each.pattern === field.pattern,
							);
						return required === undefined
							? []
							: [{ ...field, typeFromField: required.typeFromField }];
					},
				),
			});
		}
		const naming = new Set(
			described.flatMap(({ type }) =>
				(references.get(type)?.incoming ?? []).map((field) => field.type),
			),
		);
		signal?.throwIfAborted();
		const pages = await readAll(
			[...new Set([...naming, ...stored])].filter(
				(type) => !components.has(type),
			),
			async (type, stop): Promise<[string, ComponentBody[]]> => {
				const page = await readRows(
					queryClient,
					referenceRowsQueryOptions(project, name, type, target),
					stop,
				);
				return [type, page.items];
			},
			signal,
		);
		for (const [type, items] of pages) components.set(type, items);
		stored = new Set();
		landing = landingDeletes(record, rows);
		const names = new Map<string, ReadonlySet<string>>();
		const held = ({ type, name: component }: EntryKey) => {
			let known = names.get(type);
			if (known === undefined) {
				known = new Set((components.get(type) ?? []).map((body) => body.name));
				names.set(type, known);
			}
			return known.has(component);
		};
		const found = landingCascades(record, rows, eitherWay);
		pending = new Set(
			[
				...found.landing.flatMap((entry) =>
					entry.cascade ? entry.referrers.filter(held) : [],
				),
				...found.creates.values(),
			]
				.filter((key) => !references.has(key.type))
				.map(({ type }) => type),
		);
	}
	return { references, landing };
}

// The rows of `type` at `version`, without the results where they cannot be read.
export async function rowsAt(
	queryClient: QueryClient,
	{ project, name }: Place,
	type: string,
	version: string,
	signal?: AbortSignal,
): Promise<{ page: ComponentPage; results: boolean }> {
	try {
		const page = await readRows(
			queryClient,
			componentRowsQueryOptions(project, name, type, version),
			signal,
		);
		return { page, results: true };
	} catch (error) {
		if (isApiNotFound(error) || signal?.aborted) throw error;
		const page = await readRows(
			queryClient,
			referenceRowsQueryOptions(project, name, type, version),
			signal,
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
	const pages = await settledAll(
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
