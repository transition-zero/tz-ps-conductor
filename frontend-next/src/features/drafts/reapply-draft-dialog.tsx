import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import {
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
} from "@/features/components/utils";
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
	leftOut,
	needsChoice,
	type Rebase,
	type RebaseItem,
	type SeriesLeftOut,
	seriesLeftOutCounts,
	unresolved,
} from "@/features/drafts/rebase";
import type { DraftRecord } from "@/features/drafts/record";
import { draftKey, replaceDraft } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useShownValue } from "@/features/drafts/use-shown-value";
import { useStaleWords } from "@/features/drafts/use-stale-words";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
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
	// Why the network could not be read when Apply checked it.
	const [unchecked, setUnchecked] = useState<string>();

	// A plan stands until the draft changes or the network is seen on another version;
	// Try again clears `read` to plan again.
	useEffect(() => {
		if (record === undefined) {
			onDone();
			return;
		}
		if (
			read !== undefined &&
			read.planned === record &&
			("error" in read || latest == null || read.rebase.target === latest)
		) {
			return;
		}
		const reading = new AbortController();
		readRebase(queryClient, { project, name }, record, reading.signal).then(
			(rebase) => {
				if (reading.signal.aborted) return;
				setChoices(new Map());
				setUnchecked(undefined);
				setRead({ planned: record, rebase });
			},
			(error: unknown) => {
				if (reading.signal.aborted) return;
				setRead({ planned: record, error: problemOf(error)?.detail });
			},
		);
		return () => reading.abort();
	}, [queryClient, project, name, record, onDone, read, latest]);

	const rebase =
		read !== undefined && "rebase" in read ? read.rebase : undefined;
	const target = rebase?.target ?? latest ?? undefined;
	const targetNumber = useVersionNumber(project, name, target);
	const { moved, oneBase, behind, drafted } = useStaleWords(
		project,
		name,
		record,
		target,
	);
	const now =
		targetNumber === undefined ? undefined : i18n.number(targetNumber);
	const on = now === undefined ? t`the new version` : t`v${now}`;
	const planned =
		read?.planned === record && (latest == null || rebase?.target === latest);
	const left = rebase === undefined ? 0 : unresolved(rebase, choices);

	const detail = (item: RebaseItem): string[] | undefined => {
		if (item.dropped === "already-deleted")
			return [t`already deleted in ${on}`];
		if (item.dropped === "already-applied") return [t`already so in ${on}`];
		if (item.gone) return [t`no longer in ${on}`];
		const taken = item.taken?.name;
		const lines = [
			...(taken === undefined ? [] : [t`${taken} is taken in ${on}`]),
			...item.conflicts.map((conflict) => {
				const field = conflict.field;
				const before = shown(conflict.before);
				const mine = shown(conflict.mine);
				const theirs = shown(conflict.theirs);
				return t`${field}: ${before} → ${mine} · ${on} has ${theirs}`;
			}),
		];
		return lines.length === 0 ? undefined : lines;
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

	const clashes = (rebase?.items ?? [])
		.filter((item) => !leftOut(item, choices.get(entryId(item.entry))))
		.flatMap((item) =>
			item.conflicts.map((conflict) => {
				const entryName = item.entry.name;
				const field = conflict.field;
				const theirs = shown(conflict.theirs);
				return t`${entryName}.${field} was ${theirs} in ${on}; yours wins.`;
			}),
		);

	const leftOutWords: Record<SeriesLeftOut, (count: number) => string> = {
		"axis-changed": (count) =>
			plural(count, {
				one: "# series edit is left out: the time axis changed.",
				other: "# series edits are left out: the time axis changed.",
			}),
		"axis-unverified": (count) =>
			plural(count, {
				one: "# series edit is left out: its time axis could not be checked.",
				other:
					"# series edits are left out: their time axis could not be checked.",
			}),
		"component-gone": (count) =>
			plural(count, {
				one: "# series edit is left out: its component is gone.",
				other: "# series edits are left out: their components are gone.",
			}),
		"create-dropped": (count) =>
			plural(count, {
				one: "# series edit is left out with the component it belongs to.",
				other:
					"# series edits are left out with the components they belong to.",
			}),
	};
	const seriesLeftOut = Array.from(
		rebase === undefined ? [] : seriesLeftOutCounts(rebase, choices),
		([why, count]) => leftOutWords[why](count),
	);

	const apply = async () => {
		if (rebase === undefined || read === undefined) return;
		onApplyingChange(true);
		setUnchecked(undefined);
		// Read with the network so the grid can show the target's rows once written.
		const indexed = queryClient.prefetchQuery(
			componentSeriesQueryOptions(project, name, rebase.target),
		);
		const current = await queryClient
			.fetchQuery({ ...getGetNetworkQueryOptions(project, name), staleTime: 0 })
			.then(
				(network) => ({ version: network.version_id }),
				(error: unknown) => ({
					error:
						problemOf(error)?.detail ?? t`Could not read the current version.`,
				}),
			);
		await indexed;
		if ("error" in current) {
			onApplyingChange(false);
			setUnchecked(current.error);
			return;
		}
		if (current.version != null && current.version !== rebase.target) {
			onApplyingChange(false);
			setRead(undefined);
			toast.add({
				title: t`A newer version was saved, so check your changes again.`,
				type: "warning",
			});
			return;
		}
		const next = applyRebase(read.planned, rebase, choices);
		const outcome = await replaceDraft(project, name, read.planned, next);
		onApplyingChange(false);
		if (outcome === "changed") {
			toast.add({
				title: t`Your draft changed in another tab, so check it again.`,
				type: "warning",
			});
		}
		if (outcome === "diverged") {
			toast.add({
				title: t`Your draft changed in another tab.`,
				description: t`This tab's edits were never stored, so nothing was re-applied over it. Reload the page to work on the stored draft.`,
				type: "warning",
			});
		}
		if (outcome === "refused") {
			toast.add({
				title: t`This browser would not store the re-applied draft.`,
				description: t`Your draft is as it was. Try again.`,
				type: "warning",
			});
		}
		if (outcome !== "stored") return;
		// The refusals answered the draft on the version it left.
		useSaveVersion.getState().refuse(draftKey(project, name), []);
		// The grid shows the rows the plan read at once, so no row the target removed
		// stays to be edited; the rest are read again.
		for (const type of new Set(read.planned.entries.map((each) => each.type))) {
			const landed = queryClient.getQueryData(
				componentRowsQueryOptions(project, name, type, rebase.target).queryKey,
			);
			if (landed !== undefined)
				queryClient.setQueryData(
					componentRowsQueryOptions(project, name, type).queryKey,
					landed,
				);
		}
		void invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
		onDone();
		toast.add({
			title:
				next === undefined
					? t`Nothing is left to save.`
					: t`Re-applied on ${on}`,
			description: [
				clashes.length === 0 ? t`No clashes.` : clashes.slice(0, 2).join(" "),
				...seriesLeftOut,
			].join(" "),
			type: "success",
		});
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Re-apply your changes on ${on}`}</DialogTitle>
				<DialogDescription>
					{behind === ""
						? t`The server said your draft is out of date, but ${on} is still the latest version.`
						: moved
							? `${now === undefined ? t`The new version was saved after your draft started.` : t`v${now} was saved after your draft started.`} ${oneBase ? drafted : behind}`
							: behind}{" "}
					{t`Re-applying replays them on ${on}; where both changed the same field, yours wins.`}
				</DialogDescription>
			</DialogHeader>
			{read !== undefined && "error" in read && (
				<ReapplyDraftDialogAlert
					message={read.error ?? t`Could not read the current version.`}
					onRetry={() => setRead(undefined)}
				/>
			)}
			{unchecked !== undefined && (
				<ReapplyDraftDialogAlert
					message={unchecked}
					disabled={applying}
					onRetry={() => void apply()}
				/>
			)}
			{rows.length > 0 && (
				<DraftChangeList label={t`Changes to re-apply`} rows={rows} />
			)}
			{seriesLeftOut.length > 0 && (
				<div
					role="note"
					aria-label={t`Series edits left out`}
					className="rounded-md border border-border px-3 py-2 text-foreground-secondary text-sm"
				>
					{seriesLeftOut.map((sentence) => (
						<p key={sentence}>{sentence}</p>
					))}
				</div>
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

function ReapplyDraftDialogAlert({
	message,
	disabled,
	onRetry,
}: {
	message: string;
	disabled?: boolean;
	onRetry: () => void;
}) {
	const { t } = useLingui();
	return (
		<div
			role="alert"
			className="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
		>
			<p className="min-w-0 flex-1">{message}</p>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={disabled}
				onClick={onRetry}
			>
				{t`Try again`}
			</Button>
		</div>
	);
}
