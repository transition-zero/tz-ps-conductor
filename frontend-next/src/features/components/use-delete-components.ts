import { useLingui } from "@lingui/react/macro";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { getGetComponentReferrersQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import { useMemo, useState } from "react";
import {
	applyDeletePlan,
	type DeleteReading,
	type DraftReferences,
	isQuiet,
	planDeletes,
} from "@/features/components/delete-plan";
import {
	componentTypeQueryOptions,
	loadRenameScope,
} from "@/features/components/utils";
import {
	type Draft,
	type DraftRow,
	type EntryKey,
	emptyDraft,
	findEntry,
	type IncomingField,
	restoreComponent,
	revertName,
} from "@/features/drafts/draft";
import { readDraft, updateDraft } from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

interface Pending {
	readings: DeleteReading[];
	created: EntryKey[];
	references: DraftReferences;
}

async function readDraftReferences(
	queryClient: QueryClient,
	framework: string,
	draft: Draft | undefined,
	componentTypeOf: (type: string) => string,
): Promise<DraftReferences> {
	const types = new Set(
		(draft?.entries ?? [])
			.filter((entry) => entry.op !== "delete")
			.map((entry) => entry.type),
	);
	const descriptions = await Promise.all(
		[...types].map(
			async (type) =>
				[
					type,
					await queryClient.ensureQueryData(
						componentTypeQueryOptions(framework, type),
					),
				] as const,
		),
	);
	return { descriptions: new Map(descriptions), componentTypeOf };
}

// A delete that removes only creates and leaves nothing naming nothing applies at once;
// any other reads what refers to the components and waits, as `plan`, for `confirm` or
// `cancel`. Both are one draft change, which one Undo takes back.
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
}: {
	project: string;
	name: string;
	framework: string;
	type: string;
	base: string | undefined;
	componentType: string;
	// component_type -> url token
	tokens: ReadonlyMap<string, string>;
	incoming: readonly IncomingField[];
	// False on an earlier version, which never opens the draft database.
	enabled: boolean;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [pending, setPending] = useState<Pending>();
	// The plan follows the draft, which another tab can change while the dialog is open.
	const draft = useDraft(project, name, enabled);
	const plan = useMemo(
		() =>
			pending &&
			planDeletes(
				draft ?? emptyDraft(base ?? ""),
				pending.readings,
				pending.created,
				pending.references,
			),
		[draft, pending, base],
	);
	const componentTypeOf = useMemo(() => {
		const byToken = new Map([...tokens].map(([kind, token]) => [token, kind]));
		return (token: string) => byToken.get(token) ?? token;
	}, [tokens]);

	const write = (change: (current: Draft) => Draft) => {
		if (base === undefined) return;
		useDraftUndo
			.getState()
			.undoable(project, name, () => updateDraft(project, name, base, change));
	};

	const apply = async ({ readings, created, references }: Pending) => {
		const renamed = readings
			.map(({ key }) => key)
			.filter((key) => {
				const entry = findEntry(
					readDraft(project, name) ?? emptyDraft(""),
					key,
				);
				return entry?.op === "update" && "name" in entry.patch;
			});
		const scopes = new Map(
			await Promise.all(
				renamed.map(
					async (key) =>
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
		write((current) =>
			applyDeletePlan(
				current,
				planDeletes(current, readings, created, references),
				(draft, key) => {
					const scope = scopes.get(key.name);
					return scope === undefined ? draft : revertName(draft, key, scope);
				},
			),
		);
	};

	const start = async (chosen: readonly DraftRow[]) => {
		const rows = chosen.filter((row) => row.status !== "deleted");
		const [first] = rows;
		if (first === undefined || base === undefined) return;
		const keys = (some: DraftRow[]) =>
			some.map((row): EntryKey => ({ type, name: row.key }));
		const created = keys(rows.filter((row) => row.status === "created"));
		const saved = keys(rows.filter((row) => row.status !== "created"));
		let next: Pending;
		try {
			const current = readDraft(project, name);
			const version = current?.baseVersion ?? base;
			const [readings, references] = await Promise.all([
				Promise.all(
					saved.map(async (key) => ({
						key,
						referrers: await queryClient.fetchQuery(
							getGetComponentReferrersQueryOptions(project, name, {
								type: key.type,
								name: key.name,
								version,
							}),
						),
					})),
				),
				readDraftReferences(queryClient, framework, current, componentTypeOf),
			]);
			next = { readings, created, references };
		} catch (error) {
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
		const now = readDraft(project, name) ?? emptyDraft(base);
		if (isQuiet(planDeletes(now, next.readings, next.created, next.references)))
			await apply(next);
		else setPending(next);
	};

	return {
		start: (rows: readonly DraftRow[]) => void start(rows),
		plan,
		confirm: () => {
			if (pending !== undefined) void apply(pending);
			setPending(undefined);
		},
		cancel: () => setPending(undefined),
		restore: (row: DraftRow) =>
			write((current) => restoreComponent(current, { type, name: row.key })),
	};
}
