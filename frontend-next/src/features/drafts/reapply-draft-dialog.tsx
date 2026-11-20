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
	entryId,
	mustDrop,
	type Rebase,
	type RebaseItem,
	unresolved,
} from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { replaceDraft } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useShownValue } from "@/features/drafts/use-shown-value";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount } from "@/features/drafts/utils";
import { typeLabel } from "@/features/networks/utils";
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
	const [drops, setDrops] = useState<ReadonlySet<string>>(new Set());

	useEffect(() => {
		if (record === undefined) {
			onDone();
			return;
		}
		let cancelled = false;
		readRebase(queryClient, { project, name }, record).then(
			(rebase) => {
				if (cancelled) return;
				setDrops(new Set());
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
	}, [queryClient, project, name, record, onDone]);

	const rebase =
		read !== undefined && "rebase" in read ? read.rebase : undefined;
	const targetNumber = useVersionNumber(
		project,
		name,
		rebase?.target ?? latest ?? undefined,
	);
	const baseNumber = useVersionNumber(project, name, record?.baseVersion);
	const now = targetNumber === undefined ? "" : i18n.number(targetNumber);
	const was =
		baseNumber === undefined
			? t`an earlier version`
			: t`v${i18n.number(baseNumber)}`;
	const count = changeCount(record);
	const planned = read?.planned === record;
	const left = rebase === undefined ? 0 : unresolved(rebase, drops);
	const clashes =
		rebase?.items.reduce((sum, item) => sum + item.conflicts.length, 0) ?? 0;

	const detail = (item: RebaseItem): string | undefined => {
		if (item.dropped === "already-deleted")
			return t`already deleted in v${now}`;
		if (item.dropped === "already-applied") return t`already so in v${now}`;
		if (item.gone) return t`no longer in v${now}`;
		if (item.taken !== undefined) {
			const type = typeLabel(item.entry.type);
			const taken = item.taken.name;
			return t`v${now} already has ${type} named ${taken}`;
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
			return t`${field}: ${before} → ${mine} · v${now} has ${theirs}`;
		}
		const fields = item.conflicts.map((each) => each.field).join(", ");
		return t`v${now} also changed ${fields}`;
	};

	const rows = (rebase?.items ?? []).map((item): DraftChangeListRow => {
		const id = entryId(item.entry);
		const dropped = drops.has(id);
		return {
			entry: item.entry,
			detail: detail(item),
			muted: item.outcome === "dropped" || dropped,
			action: mustDrop(item) && (
				<Toggle
					size="xs"
					className="border"
					aria-label={t`Drop ${item.entry.name}`}
					pressed={dropped}
					disabled={applying}
					onPressedChange={(pressed) => {
						const next = new Set(drops);
						if (pressed) next.add(id);
						else next.delete(id);
						setDrops(next);
					}}
				>
					{t`Drop`}
				</Toggle>
			),
		};
	});

	const apply = async () => {
		if (rebase === undefined || read === undefined) return;
		onApplyingChange(true);
		const next = applyRebase(read.planned, rebase, drops);
		const replaced = await replaceDraft(project, name, read.planned, next);
		onApplyingChange(false);
		if (!replaced) {
			toast.add({
				title: t`Your draft changed in another tab, so check it again.`,
				type: "warning",
			});
			return;
		}
		onDone();
		toast.add({
			title:
				next === undefined
					? t`Nothing is left to save.`
					: t`Re-applied on v${now}`,
			type: "success",
		});
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Re-apply your changes on v${now}`}</DialogTitle>
				<DialogDescription>
					{t`v${now} was saved after your draft started.`}{" "}
					{plural(count, {
						one: `Your # change was drafted on ${was}.`,
						other: `Your # changes were drafted on ${was}.`,
					})}{" "}
					{t`Re-applying replays them on v${now}; where both changed the same field, yours wins.`}
				</DialogDescription>
			</DialogHeader>
			{read !== undefined && "error" in read && (
				<p
					role="alert"
					className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{read.error ?? t`Could not read the current version.`}
				</p>
			)}
			{rows.length > 0 && (
				<DraftChangeList label={t`Changes to re-apply`} rows={rows} />
			)}
			{clashes > 0 && (
				<p className="text-sm text-muted-foreground">
					{plural(clashes, {
						one: `# field was also changed in v${now}. Yours replaces it.`,
						other: `# fields were also changed in v${now}. Yours replace them.`,
					})}
				</p>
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
					{t`Re-apply on v${now}`}
				</Button>
			</DialogFooter>
		</>
	);
}
