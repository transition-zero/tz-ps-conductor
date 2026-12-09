import { useLingui } from "@lingui/react/macro";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
	getGetComponentReferrersQueryOptions,
	getListComponentsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { forgetAutoColour } from "@/features/components/auto-colour";
import {
	applyDeletePlan,
	type DeletePlan,
	type DeleteRoot,
	isQuiet,
	planDeletes,
	type ReferenceField,
	type ReferenceGraph,
	takenTypes,
} from "@/features/components/delete-plan";
import {
	componentTypeQueryOptions,
	incomingFields,
	type LoadedRenameScope,
	loadRenameScope,
} from "@/features/components/utils";
import {
	currentName,
	type Draft,
	type DraftRow,
	type EntryKey,
	emptyDraft,
	findEntry,
	type IncomingField,
	restoreComponent,
	revertName,
} from "@/features/drafts/draft";
import {
	readDraft,
	readDraftRecord,
	updateDraft,
} from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

interface Graph extends ReferenceGraph {
	// False when every root is a create, which only draft entries can name.
	savedRead: boolean;
	incoming: Map<string, readonly ReferenceField[]>;
	rows: Map<string, readonly ComponentBody[]>;
}

// By `keyId`, for each saved root the draft renames: the name it was renamed to when
// the scope was read, and what taking the rename back must rewrite.
type Scopes = ReadonlyMap<string, { to: string } & LoadedRenameScope>;

interface Pending {
	roots: DeleteRoot[];
	graph: Graph;
	scopes: Scopes;
	version: string;
	label: string;
}

interface Place {
	project: string;
	name: string;
	framework: string;
	version: string;
}

const keyId = ({ type, name }: EntryKey) => JSON.stringify([type, name]);

function newGraph(
	tokens: ReadonlyMap<string, string>,
	savedRead: boolean,
): Graph {
	const byToken = new Map([...tokens].map(([kind, token]) => [token, kind]));
	return {
		componentTypeOf: (token) => byToken.get(token) ?? token,
		savedRead,
		incoming: new Map(),
		rows: new Map(),
	};
}

// Reads the types the delete reaches, a type's referrers only once the cascade takes
// one of its components, until the plan takes nothing new. The rows are read without
// their results, which a delete does not need.
async function extendGraph(
	queryClient: QueryClient,
	{ project, name, framework, version }: Place,
	tokens: ReadonlyMap<string, string>,
	roots: readonly DeleteRoot[],
	start: Iterable<string>,
	graph: Graph,
): Promise<void> {
	const readDescription = (type: string) =>
		queryClient.ensureQueryData(componentTypeQueryOptions(framework, type));
	const expand = async (type: string) => {
		const fields = incomingFields(
			(await readDescription(type)).referenced_by,
			tokens,
		);
		const resolved = await Promise.all(
			fields.map(async (field: IncomingField) => {
				const holder = await readDescription(field.type);
				const references =
					field.pattern === null
						? holder.fields.find((each) => each.name === field.field)
								?.references
						: holder.port_families.find((each) => each.name === field.field)
								?.references;
				if (!graph.rows.has(field.type)) {
					const page = graph.savedRead
						? await queryClient.ensureQueryData(
								getListComponentsQueryOptions(project, name, field.type, {
									version,
								}),
							)
						: { items: [] };
					graph.rows.set(field.type, page.items);
				}
				return references?.kind === "component"
					? [
							{
								...field,
								typeFromField: references.type_from_field,
								required: references.strength === "required",
							},
						]
					: [];
			}),
		);
		graph.incoming.set(type, resolved.flat());
	};
	const unread = (types: Iterable<string>) =>
		new Set([...types].filter((type) => !graph.incoming.has(type)));
	const taken = () =>
		takenTypes(readDraft(project, name) ?? emptyDraft(version), roots, graph);
	let pending = unread([...start, ...taken()]);
	while (pending.size > 0) {
		await Promise.all([...pending].map(expand));
		pending = unread(taken());
	}
}

// An update of a typed reference, its value or its type field, is read through the
// saved row, which holds the half the patch leaves out.
function patchesTypedReference(draft: Draft, graph: ReferenceGraph): boolean {
	const typed = [...graph.incoming.values()].flat().flatMap((field) => {
		if (field.typeFromField === null) return [];
		const pattern = field.pattern === null ? null : new RegExp(field.pattern);
		return [
			{
				type: field.type,
				typeField: field.typeFromField,
				matches: (attribute: string) =>
					pattern === null
						? attribute === field.field
						: pattern.test(attribute),
			},
		];
	});
	return draft.entries.some(
		(entry) =>
			entry.op === "update" &&
			typed.some(
				({ type, typeField, matches }) =>
					type === entry.type &&
					(typeField in entry.patch || Object.keys(entry.patch).some(matches)),
			),
	);
}

const touchesSaved = (plan: DeletePlan) =>
	plan.deletes.length > 0 ||
	plan.folded.length > 0 ||
	plan.widened.length > 0 ||
	plan.reverts.length > 0 ||
	plan.rows.some((row) => !row.target && !row.unsaved);

// A delete that removes only creates and leaves nothing naming nothing applies at once;
// any other reads what refers to the components and waits, as `plan`, for `confirm` or
// `cancel`. Both are one draft change, which one Undo takes back. Each confirm plans
// again over the draft as it then stands, reading first what that plan needs.
export function useDeleteComponents({
	project,
	name,
	framework,
	type,
	base,
	current,
	componentType,
	tokens,
	incoming,
	enabled,
	onDeleted,
	onConfirmFailed,
}: {
	project: string;
	name: string;
	framework: string;
	type: string;
	base: string | undefined;
	// The network's version. While it is not `base`, the rows shown are behind it, and a
	// confirm writes nothing, as an edit does not.
	current: string | null | undefined;
	componentType: string;
	// component_type -> url token; undefined until the type list is read, which says
	// what can refer to a component.
	tokens: ReadonlyMap<string, string> | undefined;
	incoming: readonly IncomingField[];
	// False on an earlier version, which never opens the draft database.
	enabled: boolean;
	// Given the saved components the plan deletes as roots, a folded one among them.
	onDeleted: (deleted: readonly EntryKey[]) => void;
	// After a confirm whose reads failed, once the dialog has closed.
	onConfirmFailed: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [pending, setPending] = useState<Pending>();
	const [reading, setReading] = useState(false);
	// The read a later one, or leaving the page, makes stale.
	const ticket = useRef(0);
	// The progress toast of the current read, which leaving the page closes.
	const progressToast = useRef<string>(undefined);
	// Where the delete started: a slow read disables the bar's Delete, which drops its
	// focus before the dialog opens, so the dialog cannot know it.
	const opener = useRef<HTMLElement>(undefined);
	// Read when a confirm's reads finish, by then a later render's.
	const versions = useRef({ base, current });
	useLayoutEffect(() => {
		versions.current = { base, current };
	}, [base, current]);
	useEffect(
		() => () => {
			ticket.current += 1;
			if (progressToast.current !== undefined)
				toast.close(progressToast.current);
		},
		[],
	);
	// A page that may no longer write, as when another tab takes the network over, drops
	// the delete it was reading or asking about.
	useEffect(() => {
		if (enabled) return;
		ticket.current += 1;
		if (progressToast.current !== undefined) toast.close(progressToast.current);
		progressToast.current = undefined;
		setPending(undefined);
		setReading(false);
	}, [enabled]);
	// The plan follows the draft, which another tab can change while the dialog is open.
	const draft = useDraft(project, name, enabled);
	const plan = useMemo(
		() =>
			pending &&
			planDeletes(
				draft ?? emptyDraft(base ?? ""),
				pending.roots,
				pending.graph,
			),
		[draft, pending, base],
	);

	if (plan?.rows.every((row) => !row.target)) setPending(undefined);

	// A delete keeps Undo even when it empties the draft: a create it removed has no
	// other way back.
	const write = (change: (current: Draft) => Draft, keepEmptied = false) => {
		if (base === undefined) return;
		useDraftUndo
			.getState()
			.undoable(
				project,
				name,
				() => updateDraft(project, name, base, change),
				keepEmptied,
			);
	};

	// Each delete of the plan whose root the draft renames, with a scope read for the
	// name it now has; one read for an earlier name, or that misses a reference the
	// draft has gained since, is read again.
	const readScopes = async (
		current: Draft,
		planned: DeletePlan,
		graph: ReferenceGraph,
		held: Scopes,
	): Promise<Scopes> => {
		const renamed = planned.dropped.flatMap((key) => {
			const entry = findEntry(current, key);
			return entry?.op === "update" && "name" in entry.patch
				? [{ key, to: currentName(entry) }]
				: [];
		});
		return new Map(
			await Promise.all(
				renamed.map(async ({ key, to }) => {
					const known = held.get(keyId(key));
					if (known?.to === to && known.covers(current, key))
						return [keyId(key), known] as const;
					const loaded = await loadRenameScope(
						queryClient,
						{ project, name, framework },
						key.type === type ? componentType : graph.componentTypeOf(key.type),
						key.type === type ? incoming : (graph.incoming.get(key.type) ?? []),
						current,
						key,
						false,
					);
					return [keyId(key), { to, ...loaded }] as const;
				}),
			),
		);
	};

	// Runs `work`'s reads with Delete off and a progress toast, then what it returns,
	// unless a read failed, which it says, or a later run took over.
	const run = async (
		label: string,
		work: (announce: () => void) => Promise<() => void>,
		failed?: () => void,
		quietly = false,
	): Promise<void> => {
		const mine = ++ticket.current;
		setReading(true);
		let progress: string | undefined;
		const announce = () => {
			if (mine !== ticket.current) return;
			progress ??= toast.add({
				title: t`Reading what refers to ${label}…`,
				type: "loading",
				timeout: 0,
			});
			progressToast.current = progress;
		};
		if (!quietly) announce();
		let finish: () => void;
		try {
			finish = await work(announce);
		} catch (error) {
			if (mine !== ticket.current) return;
			toast.add({
				title: t`Couldn't read what refers to ${label}.`,
				description: problemOf(error)?.detail,
				type: "error",
			});
			failed?.();
			return;
		} finally {
			if (progress !== undefined) toast.close(progress);
			if (mine === ticket.current) {
				progressToast.current = undefined;
				setReading(false);
			}
		}
		if (mine === ticket.current) finish();
	};

	// Says so when the draft or the network left `version` while the delete was read.
	const movedFrom = (version: string) => {
		const shown = versions.current;
		const drafted = readDraftRecord(project, name)?.baseVersion;
		if (
			(drafted ?? shown.base) === version &&
			(shown.current === undefined || shown.current === shown.base)
		)
			return false;
		toast.add({
			title:
				drafted !== undefined && drafted !== version
					? t`The draft moved to another version while the delete was read. Delete again.`
					: t`The network moved to another version while the delete was read. Delete again.`,
			type: "error",
		});
		return true;
	};

	const apply = (planned: Pending, scopes: Scopes) => {
		let deleted: readonly EntryKey[] = [];
		let removed: readonly EntryKey[] = [];
		write((current) => {
			const made = planDeletes(current, planned.roots, planned.graph);
			deleted = [...made.deletes.map(({ key }) => key), ...made.folded];
			removed = made.created;
			return applyDeletePlan(current, made, (draft, key) => {
				const held = scopes.get(keyId(key));
				return held === undefined ? draft : revertName(draft, key, held.scope);
			});
		}, true);
		for (const { key } of planned.roots)
			forgetAutoColour(project, name, key.type, key.name);
		for (const key of [...deleted, ...removed])
			forgetAutoColour(project, name, key.type, key.name);
		onDeleted(deleted);
	};

	const start = (chosen: readonly DraftRow[]) => {
		opener.current =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: undefined;
		const rows = chosen.filter((row) => row.status !== "deleted");
		const [first] = rows;
		if (
			first === undefined ||
			base === undefined ||
			tokens === undefined ||
			reading
		)
			return;
		const roots = rows.map(
			(row): DeleteRoot => ({
				key: { type, name: row.key },
				created: row.status === "created",
				...(row.id === undefined ? {} : { id: row.id }),
			}),
		);
		const component = first.body.name;
		const label = rows.length === 1 ? component : t`these components`;
		const createsOnly = roots.every((root) => root.created);
		void run(
			label,
			async (announce) => {
				const version = readDraftRecord(project, name)?.baseVersion ?? base;
				// One root of each type: the reads only seed which types to read, and
				// `extendGraph` reaches every type a cascade takes.
				const seeded = new Set<string>();
				const readings = await Promise.all(
					roots
						.filter(({ created, key }) => {
							if (created || seeded.has(key.type)) return false;
							seeded.add(key.type);
							return true;
						})
						.map(({ key }) =>
							queryClient.fetchQuery(
								getGetComponentReferrersQueryOptions(project, name, {
									type: key.type,
									name: key.name,
									version,
								}),
							),
						),
				);
				const seed = [
					type,
					...readings.flatMap((read) => [
						...read.required.map((each) => each.type),
						...read.cascade.map((each) => each.type),
						...read.advisory.map((each) => each.type),
					]),
				];
				const place = { project, name, framework, version };
				let graph = newGraph(tokens, !createsOnly);
				await extendGraph(queryClient, place, tokens, roots, seed, graph);
				const now = readDraft(project, name) ?? emptyDraft(version);
				let planned = planDeletes(now, roots, graph);
				// A saved row the draft points at a create needs its saved row after all.
				if (
					!graph.savedRead &&
					(touchesSaved(planned) || patchesTypedReference(now, graph))
				) {
					announce();
					graph = newGraph(tokens, true);
					await extendGraph(queryClient, place, tokens, roots, seed, graph);
					planned = planDeletes(now, roots, graph);
				}
				const scopes = await readScopes(now, planned, graph, new Map());
				const next: Pending = { roots, graph, scopes, version, label };
				return () => {
					const latest = readDraft(project, name) ?? emptyDraft(version);
					if (!isQuiet(planDeletes(latest, roots, graph))) setPending(next);
					else if (!movedFrom(version)) apply(next, scopes);
				};
			},
			undefined,
			createsOnly,
		);
	};

	const confirm = (held: Pending) => {
		if (tokens === undefined) return;
		const moved = () => {
			if (!movedFrom(held.version)) return false;
			onConfirmFailed();
			return true;
		};
		if (moved()) return;
		// What the dialog listed: the rows it removes, with the fields it shows for each, and
		// the fields left naming nothing.
		const listedIds = (planned: DeletePlan) => [
			...planned.rows.map((row) =>
				JSON.stringify([
					keyId(row),
					row.shown,
					row.attributes,
					row.refersTo ?? [],
				]),
			),
			...planned.advisory.map(({ type, name, attribute }) =>
				JSON.stringify([type, name, attribute]),
			),
		];
		const shown = new Set(
			listedIds(
				planDeletes(
					readDraft(project, name) ?? emptyDraft(held.version),
					held.roots,
					held.graph,
				),
			),
		);
		void run(
			held.label,
			async () => {
				const place = { project, name, framework, version: held.version };
				await extendGraph(
					queryClient,
					place,
					tokens,
					held.roots,
					[],
					held.graph,
				);
				const now = readDraft(project, name) ?? emptyDraft(held.version);
				let graph = held.graph;
				let planned = planDeletes(now, held.roots, graph);
				// As at the start: a draft change made since can need the saved rows.
				if (
					!graph.savedRead &&
					(touchesSaved(planned) || patchesTypedReference(now, graph))
				) {
					graph = newGraph(tokens, true);
					await extendGraph(
						queryClient,
						place,
						tokens,
						held.roots,
						[type],
						graph,
					);
					planned = planDeletes(now, held.roots, graph);
				}
				const scopes = await readScopes(now, planned, graph, held.scopes);
				const next: Pending = { ...held, graph, scopes };
				return () => {
					if (moved()) return;
					const latest = planDeletes(
						readDraft(project, name) ?? emptyDraft(held.version),
						held.roots,
						graph,
					);
					// The reads, or an edit made while they ran, found more than the
					// dialog listed: it lists it and asks again.
					if (listedIds(latest).some((each) => !shown.has(each)))
						setPending(next);
					else apply(next, scopes);
				};
			},
			onConfirmFailed,
		);
	};

	return {
		// Whether a delete can start: the type list is read and no read is under way.
		available: tokens !== undefined && base !== undefined && !reading,
		reading,
		opener: () => opener.current,
		start,
		plan,
		confirm: () => {
			if (pending !== undefined) confirm(pending);
			setPending(undefined);
		},
		cancel: () => setPending(undefined),
		restore: (row: DraftRow) =>
			write((current) => restoreComponent(current, { type, name: row.key })),
	};
}
