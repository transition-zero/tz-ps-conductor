import { useLingui } from "@lingui/react/macro";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { getGetComponentReferrersQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	applyDeletePlan,
	type DeleteRoot,
	isQuiet,
	planDeletes,
	type ReferenceField,
	type ReferenceGraph,
	takenTypes,
} from "@/features/components/delete-plan";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
	incomingFields,
	loadRenameScope,
} from "@/features/components/utils";
import {
	type Draft,
	type DraftRow,
	emptyDraft,
	findEntry,
	type IncomingField,
	type RenameScope,
	restoreComponent,
	revertName,
} from "@/features/drafts/draft";
import { readDraft, updateDraft } from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

interface Pending {
	roots: DeleteRoot[];
	graph: ReferenceGraph;
	// By saved name, for each saved root the draft renames.
	scopes: ReadonlyMap<string, RenameScope>;
}

interface Place {
	project: string;
	name: string;
	framework: string;
	version: string;
}

// Reads the types the delete reaches, a type's referrers only once the cascade takes
// one of its components, until the plan takes nothing new.
async function readGraph(
	queryClient: QueryClient,
	{ project, name, framework, version }: Place,
	tokens: ReadonlyMap<string, string>,
	roots: readonly DeleteRoot[],
	start: Iterable<string>,
): Promise<ReferenceGraph> {
	const byToken = new Map([...tokens].map(([kind, token]) => [token, kind]));
	const incoming = new Map<string, readonly ReferenceField[]>();
	const rows = new Map<string, readonly ComponentBody[]>();
	const graph: ReferenceGraph = {
		componentTypeOf: (token) => byToken.get(token) ?? token,
		incoming,
		rows,
	};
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
				if (!rows.has(field.type)) {
					const page = await queryClient.ensureQueryData(
						componentRowsQueryOptions(project, name, field.type, version),
					);
					rows.set(field.type, page.items);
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
		incoming.set(type, resolved.flat());
	};
	let pending = new Set(start);
	while (pending.size > 0) {
		await Promise.all([...pending].map(expand));
		const draft = readDraft(project, name) ?? emptyDraft(version);
		pending = new Set(
			[...takenTypes(draft, roots, graph)].filter(
				(type) => !incoming.has(type),
			),
		);
	}
	return graph;
}

// A delete that removes only creates and leaves nothing naming nothing applies at once;
// any other reads what refers to the components and waits, as `plan`, for `confirm` or
// `cancel`. Both are one draft change, which one Undo takes back. Each confirm plans
// again over the draft as it then stands.
export function useDeleteComponents({
	project,
	name,
	framework,
	type,
	base,
	componentType,
	tokens,
	incoming,
	enabled,
	onDeleted,
}: {
	project: string;
	name: string;
	framework: string;
	type: string;
	base: string | undefined;
	componentType: string;
	// component_type -> url token; undefined until the type list is read, which says
	// what can refer to a component.
	tokens: ReadonlyMap<string, string> | undefined;
	incoming: readonly IncomingField[];
	// False on an earlier version, which never opens the draft database.
	enabled: boolean;
	onDeleted: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [pending, setPending] = useState<Pending>();
	const [reading, setReading] = useState(false);
	// The read a later one, or leaving the page, makes stale.
	const ticket = useRef(0);
	useEffect(
		() => () => {
			ticket.current += 1;
		},
		[],
	);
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

	const write = (change: (current: Draft) => Draft) => {
		if (base === undefined) return;
		useDraftUndo
			.getState()
			.undoable(project, name, () => updateDraft(project, name, base, change));
	};

	const apply = ({ roots, graph, scopes }: Pending) => {
		write((current) =>
			applyDeletePlan(
				current,
				planDeletes(current, roots, graph),
				(draft, key) => {
					const scope = scopes.get(key.name);
					return scope === undefined ? draft : revertName(draft, key, scope);
				},
			),
		);
		onDeleted();
	};

	const start = async (chosen: readonly DraftRow[]) => {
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
		const mine = ++ticket.current;
		setReading(true);
		let next: Pending;
		try {
			const current = readDraft(project, name);
			const version = current?.baseVersion ?? base;
			const saved = roots.filter((root) => !root.created);
			const readings = await Promise.all(
				saved.map(({ key }) =>
					queryClient.fetchQuery(
						getGetComponentReferrersQueryOptions(project, name, {
							type: key.type,
							name: key.name,
							version,
						}),
					),
				),
			);
			const graph = await readGraph(
				queryClient,
				{ project, name, framework, version },
				tokens,
				roots,
				[
					type,
					...readings.flatMap((read) => [
						...read.required.map((each) => each.type),
						...read.cascade.map((each) => each.type),
						...read.advisory.map((each) => each.type),
					]),
				],
			);
			const renamed = saved.filter(({ key }) => {
				const entry = current && findEntry(current, key);
				return entry?.op === "update" && "name" in entry.patch;
			});
			const scopes = new Map(
				await Promise.all(
					renamed.map(
						async ({ key }) =>
							[
								key.name,
								(
									await loadRenameScope(
										queryClient,
										{ project, name, framework },
										componentType,
										incoming,
										readDraft(project, name),
										key,
									)
								).scope,
							] as const,
					),
				),
			);
			next = { roots, graph, scopes };
		} catch (error) {
			if (mine !== ticket.current) return;
			setReading(false);
			const component = first.body.name;
			toast.add({
				title:
					rows.length === 1
						? t`Couldn't read what refers to ${component}.`
						: t`Couldn't read what refers to these components.`,
				description: problemOf(error)?.detail,
				type: "error",
			});
			return;
		}
		if (mine !== ticket.current) return;
		setReading(false);
		const now = readDraft(project, name) ?? emptyDraft(base);
		if (isQuiet(planDeletes(now, next.roots, next.graph))) apply(next);
		else setPending(next);
	};

	return {
		// Whether a delete can start: the type list is read and no read is under way.
		available: tokens !== undefined && base !== undefined && !reading,
		reading,
		start: (rows: readonly DraftRow[]) => void start(rows),
		plan,
		confirm: () => {
			if (pending !== undefined) apply(pending);
			setPending(undefined);
		},
		cancel: () => setPending(undefined),
		restore: (row: DraftRow) =>
			write((current) => restoreComponent(current, { type, name: row.key })),
	};
}
