import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import {
	DraftChangeList,
	type DraftChangeListRow,
} from "@/features/drafts/draft-change-list";
import { readRebase } from "@/features/drafts/read-rebase";
import {
	applyRebase,
	type Choice,
	type Choices,
	canKeepName,
	entryId,
	needsChoice,
	type Rebase,
	type RebaseItem,
	unresolved,
} from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { draftKey, replaceDraft } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useShownValue } from "@/features/drafts/use-shown-value";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount } from "@/features/drafts/utils";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { toast } from "@/ui/toast";
import { Toggle } from "@/ui/toggle";

export function ReapplyDraftDialog() {
	const network = useReapplyDraft((state) => state.network);
	const close = useReapplyDraft((state) => state.close);
	const [applying, setApplying] = useState(false);
	return (
		<Dialog
			open={network !== null}
			onOpenChange={(next) => {
				if (!next && !applying) close();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!applying}>
				{network && (
					<ReapplyDraftDialogBody
						key={`${network.project}/${network.name}`}
						project={network.project}
						name={network.name}
						applying={applying}
						onApplyingChange={setApplying}
						onDone={close}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

// `planned` is the record the rebase was read for; a newer live draft is read again.
type Read = { planned: DraftRecord } & (
	| { rebase: Rebase }
	| { error: string | undefined }
);

function ReapplyDraftDialogBody({
	project,
	name,
	applying,
	onApplyingChange,
	onDone,
}: {
	project: string;
	name: string;
	applying: boolean;
	onApplyingChange: (applying: boolean) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const shown = useShownValue();
	const record = useDraftRecord(project, name);
	const latest = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.version_id;
	const [read, setRead] = useState<Read>();
	const [choices, setChoices] = useState<Choices>(new Map());
	const [attempt, setAttempt] = useState(0);

	// Read again when the draft, or the version it would land on, changes.
	useEffect(() => {
		if (record === undefined) {
			onDone();
			return;
		}
		void attempt;
		void latest;
		let cancelled = false;
		readRebase(queryClient, { project, name }, record).then(
			(rebase) => {
				if (cancelled) return;
				setChoices(new Map());
				setRead({ planned: record, rebase });
			},
			(error: unknown) => {
				if (cancelled) return;
				setRead({ planned: record, error: problemOf(error)?.detail });
			},
		);
		return () => {
			cancelled = true;
		};
	}, [queryClient, project, name, record, onDone, attempt, latest]);

	const rebase =
		read !== undefined && "rebase" in read ? read.rebase : undefined;
	const targetNumber = useVersionNumber(
		project,
		name,
		rebase?.target ?? latest ?? undefined,
	);
	const baseNumber = useVersionNumber(project, name, record?.baseVersion);
	const now =
		targetNumber === undefined ? undefined : i18n.number(targetNumber);
	const on = now === undefined ? t`the new version` : t`v${now}`;
	const was =
		baseNumber === undefined
			? t`an earlier version`
			: t`v${i18n.number(baseNumber)}`;
	const count = changeCount(record);
	const planned =
		read?.planned === record && (latest == null || rebase?.target === latest);
	const left = rebase === undefined ? 0 : unresolved(rebase, choices);

	const detail = (item: RebaseItem): string | undefined => {
		if (item.dropped === "already-deleted") return t`already deleted in ${on}`;
		if (item.dropped === "already-applied") return t`already so in ${on}`;
		if (item.gone) return t`no longer in ${on}`;
		if (item.taken !== undefined) {
			const taken = item.taken.name;
			return t`${taken} is taken in ${on}`;
		}
		const [conflict] = item.conflicts;
		if (conflict === undefined) return undefined;
		const theirs = shown(conflict.theirs);
		if (
			item.entry.op === "update" &&
			Object.keys(item.entry.patch).length === 1
		) {
			const before = shown(conflict.before);
			const mine = shown(conflict.mine);
			const field = conflict.field;
			return t`${field}: ${before} → ${mine} · ${on} has ${theirs}`;
		}
		const fields = item.conflicts.map((each) => each.field).join(", ");
		return t`${on} also changed ${fields}`;
	};

	const choose = (id: string, choice: Choice, pressed: boolean) => {
		const next = new Map(choices);
		if (pressed) next.set(id, choice);
		else next.delete(id);
		setChoices(next);
	};

	const rows = (rebase?.items ?? []).map((item): DraftChangeListRow => {
		const id = entryId(item.entry);
		const choice = choices.get(id);
		const entryName = item.entry.name;
		return {
			entry: item.entry,
			detail: detail(item),
			muted: item.outcome === "dropped" || choice === "drop",
			action: needsChoice(item) && (
				<span className="flex shrink-0 gap-1">
					{canKeepName(item) && (
						<Toggle
							size="xs"
							className="border"
							aria-label={t`Keep the old name of ${entryName}`}
							pressed={choice === "keep-name"}
							disabled={applying}
							onPressedChange={(pressed) => choose(id, "keep-name", pressed)}
						>
							{t`Keep the old name`}
						</Toggle>
					)}
					<Toggle
						size="xs"
						className="border"
						aria-label={t`Drop ${entryName}`}
						pressed={choice === "drop"}
						disabled={applying}
						onPressedChange={(pressed) => choose(id, "drop", pressed)}
					>
						{t`Drop`}
					</Toggle>
				</span>
			),
		};
	});

	const clashes = (rebase?.items ?? []).flatMap((item) =>
		item.conflicts.map((conflict) => {
			const entryName = item.entry.name;
			const field = conflict.field;
			return t`${entryName}.${field} was also changed in ${on}; yours wins.`;
		}),
	);

	const apply = async () => {
		if (rebase === undefined || read === undefined) return;
		onApplyingChange(true);
		const next = applyRebase(read.planned, rebase, choices);
		const outcome = await replaceDraft(project, name, read.planned, next);
		onApplyingChange(false);
		if (outcome === "changed") {
			toast.add({
				title: t`Your draft changed in another tab, so check it again.`,
				type: "warning",
			});
		}
		if (outcome !== "stored") return;
		// The refusals answered the draft on the version it left.
		useSaveVersion.getState().refuse(draftKey(project, name), []);
		onDone();
		toast.add({
			title:
				next === undefined
					? t`Nothing is left to save.`
					: t`Re-applied on ${on}`,
			description:
				clashes.length === 0 ? t`No clashes.` : clashes.slice(0, 2).join(" "),
			type: "success",
		});
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Re-apply your changes on ${on}`}</DialogTitle>
				<DialogDescription>
					{now === undefined
						? t`The new version was saved after your draft started.`
						: t`v${now} was saved after your draft started.`}{" "}
					{plural(count, {
						one: `Your # change was drafted on ${was}.`,
						other: `Your # changes were drafted on ${was}.`,
					})}{" "}
					{t`Re-applying replays them on ${on}; where both changed the same field, yours wins.`}
				</DialogDescription>
			</DialogHeader>
			{read !== undefined && "error" in read && (
				<div
					role="alert"
					className="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					<p className="min-w-0 flex-1">
						{read.error ?? t`Could not read the current version.`}
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => {
							setRead(undefined);
							setAttempt(attempt + 1);
						}}
					>
						{t`Try again`}
					</Button>
				</div>
			)}
			{rows.length > 0 && (
				<DraftChangeList label={t`Changes to re-apply`} rows={rows} />
			)}
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={applying}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="button"
					size="lg"
					disabled={rebase === undefined || !planned || left > 0 || applying}
					onClick={() => void apply()}
				>
					{t`Re-apply on ${on}`}
				</Button>
			</DialogFooter>
		</>
	);
}
