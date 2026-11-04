import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { readProblem } from "#/features/forms/problem";
import {
	type DraftRow,
	type EntryKey,
	emptyDraft,
	type IncomingField,
} from "../draft/draft";
import { readDraft, updateDraft } from "../draft/store";
import type { TypeNames } from "../type-label";
import { useDraft } from "../use-draft";
import {
	applyDeletePlan,
	type DeleteReading,
	type DraftReferences,
	planDeletes,
	readDraftReferences,
	readReferrers,
} from "./plan";

interface Pending {
	readings: DeleteReading[];
	created: EntryKey[];
	references?: DraftReferences;
}

// A delete of only draft creates applies at once; one that reaches a saved component
// reads its referrers first and waits, as `plan`, for `confirm` or `cancel`.
export function useDeleteComponents({
	project,
	network,
	framework,
	versionId,
	type,
	typeNames,
	incoming,
	undoable,
	onDeleted,
}: {
	project: string;
	network: string;
	framework: string;
	versionId: string | null | undefined;
	type: string;
	typeNames: TypeNames;
	incoming: readonly IncomingField[];
	undoable: (change: () => void) => void;
	onDeleted: () => void;
}) {
	const queryClient = useQueryClient();
	const base = versionId ?? "";
	// The plan follows the draft, which another tab can change while the dialog is open.
	const [pending, setPending] = useState<Pending>();
	const [reading, setReading] = useState(false);
	const draft = useDraft(project, network);
	const plan = useMemo(
		() =>
			pending &&
			planDeletes(
				draft ?? emptyDraft(base),
				pending.readings,
				pending.created,
				pending.references,
			),
		[draft, pending, base],
	);

	const apply = useCallback(
		({ readings, created, references }: Pending) => {
			undoable(() =>
				updateDraft(project, network, base, (current) =>
					applyDeletePlan(
						current,
						planDeletes(current, readings, created, references),
						incoming,
					),
				),
			);
			onDeleted();
		},
		[project, network, base, incoming, undoable, onDeleted],
	);

	const start = useCallback(
		async (chosen: readonly DraftRow[]) => {
			const keys = (rows: DraftRow[]): EntryKey[] =>
				rows.map((row) => ({ type, name: row.key }));
			const created = keys(chosen.filter((row) => row.status === "created"));
			const saved = keys(chosen.filter((row) => row.status !== "created"));
			if (chosen.length === 0) {
				return;
			}
			if (saved.length === 0) {
				apply({ readings: [], created });
				return;
			}
			setReading(true);
			try {
				const current = readDraft(project, network);
				const [readings, references] = await Promise.all([
					readReferrers(
						queryClient,
						{
							project,
							network,
							version: current?.baseVersion ?? versionId ?? undefined,
						},
						saved,
					),
					readDraftReferences(queryClient, framework, current, typeNames),
				]);
				setPending({ readings, created, references });
			} catch (error) {
				toast.error(
					readProblem(error)?.detail ??
						"Could not read what requires these components.",
				);
			} finally {
				setReading(false);
			}
		},
		[
			queryClient,
			project,
			network,
			framework,
			versionId,
			type,
			typeNames,
			apply,
		],
	);

	const confirm = () => {
		if (pending !== undefined) {
			apply(pending);
		}
		setPending(undefined);
	};

	return {
		start,
		reading,
		plan,
		confirm,
		cancel: () => setPending(undefined),
	};
}
