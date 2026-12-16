import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { getListComponentsQueryKey } from "@tz-ps-conductor/sdk/generated/components/components";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type RefObject, useEffect, useRef, useState } from "react";
import {
	componentRowsQueryOptions,
	componentSeriesQueryOptions,
	referenceRowsQueryOptions,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import { type DraftEntry, sameValue } from "@/features/drafts/draft";
import {
	DraftChangeList,
	type DraftChangeListRow,
	type DraftChangeListSeries,
} from "@/features/drafts/draft-change-list";
import { holdHandover } from "@/features/drafts/draft-lock";
import { readRebase, rowsAt } from "@/features/drafts/read-rebase";
import {
	applyRebase,
	type Choice,
	type Choices,
	canKeepName,
	canRename,
	chosenEntries,
	conflictsWith,
	createsTaken,
	danglingAfter,
	entryId,
	type FieldConflict,
	keptSeriesFields,
	leftOut,
	needsChoice,
	type Rebase,
	type RebaseItem,
	type Retarget,
	type SeriesLeftOut,
	seriesAfter,
	seriesId,
	seriesLeftOutCounts,
	stillNamed,
	unresolved,
	seriesLeftOut as whyLeftOut,
} from "@/features/drafts/rebase";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import { draftKey, replaceDraft } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useFieldValue } from "@/features/drafts/use-field-value";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useStaleWords } from "@/features/drafts/use-stale-words";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { track } from "@/features/product-tips/track";
import { isApiNotFound, problemOf } from "@/lib/errors";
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

type Chosen = { renamed: number; dropped: number };

const NONE_CHOSEN: Chosen = { renamed: 0, dropped: 0 };

const chosenOf = (choices: Choices): Chosen => {
	const all = [...choices.values()];
	return {
		renamed: all.filter((choice) => choice === "rename").length,
		dropped: all.filter((choice) => choice === "drop").length,
	};
};

export function ReapplyDraftDialog() {
	const network = useReapplyDraft((state) => state.network);
	const close = useReapplyDraft((state) => state.close);
	const [applying, setApplying] = useState(false);
	const tally = useRef(NONE_CHOSEN);
	const cancel = () => {
		track("changes_moved", { outcome: "cancelled", ...tally.current });
		close();
	};
	return (
		<Dialog
			open={network !== null}
			onOpenChange={(next) => {
				if (!next && !applying) cancel();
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
						tally={tally}
						onCancel={cancel}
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
	tally,
	onCancel,
	onDone,
}: {
	project: string;
	name: string;
	applying: boolean;
	onApplyingChange: (applying: boolean) => void;
	tally: RefObject<Chosen>;
	onCancel: () => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const record = useDraftRecord(project, name);
	const latest = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.version_id;
	const [read, setRead] = useState<Read>();
	const [choices, setChoices] = useState<Choices>(new Map());
	useEffect(() => {
		tally.current = chosenOf(choices);
	}, [tally, choices]);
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
	const fieldValue = useFieldValue(
		project,
		name,
		[...new Set((rebase?.items ?? []).map(({ entry }) => entry.type))].filter(
			(type) => type !== CUSTOM_CONSTRAINTS,
		),
	);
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
	const ready = rebase !== undefined && planned && left === 0 && !applying;
	const conflicts: ReadonlyMap<string, FieldConflict[]> =
		rebase === undefined ? new Map() : conflictsWith(rebase, choices);
	const chosen: ReadonlyMap<string, DraftEntry | undefined> =
		rebase === undefined ? new Map() : chosenEntries(rebase, choices);
	const conflictsOf = (item: RebaseItem): FieldConflict[] =>
		conflicts.get(entryId(item.entry)) ?? item.conflicts;
	const taken =
		rebase === undefined ? new Map() : createsTaken(rebase, choices);
	const toTaken =
		rebase === undefined ? new Map() : danglingAfter(rebase, choices);
	const danglingOf = (item: RebaseItem): Retarget[] => [
		...(item.dangling ?? []),
		...(toTaken.get(entryId(item.entry)) ?? []),
	];

	const detail = (item: RebaseItem): string[] | undefined => {
		if (item.dropped === "already-deleted")
			return [t`already deleted in ${on}`];
		if (item.dropped === "already-applied") return [t`already so in ${on}`];
		const taken = item.taken?.name;
		const lines = [
			...(item.gone ? [t`no longer in ${on}`] : []),
			...(taken === undefined ? [] : [t`${taken} is taken in ${on}`]),
			// A clash with the value the draft gives is a reference awaiting a rename's
			// choice, which works it out again.
			...(item.gone
				? []
				: conflictsOf(item)
						.filter(({ mine, theirs }) => !sameValue(mine, theirs))
						.map((conflict) => {
							const field = conflict.field;
							const type = item.entry.type;
							const before = fieldValue(type, field, conflict.before);
							const mine = fieldValue(type, field, conflict.mine);
							const theirs = fieldValue(type, field, conflict.theirs);
							return sameValue(conflict.before, conflict.mine)
								? t`${field}: ${mine} (kept) · ${on} has ${theirs}`
								: t`${field}: ${before} → ${mine} · ${on} has ${theirs}`;
						})),
			...stillNamed(item.retargeted, choices).map(
				({ field, name: retargeted }) =>
					t`${field} now names ${on}'s ${retargeted}`,
			),
			...danglingOf(item).map(
				({ field, name: dangling }) =>
					t`${field} names ${dangling}, which is not in ${on}`,
			),
		];
		return lines.length === 0 ? undefined : lines;
	};

	const choose = (id: string, choice: Choice, pressed: boolean) => {
		const next = new Map(choices);
		if (pressed) next.set(id, choice);
		else next.delete(id);
		setChoices(next);
	};

	const keptSeries =
		rebase === undefined
			? new Map<string, ReadonlySet<string>>()
			: keptSeriesFields(rebase, choices);
	const rows = (rebase?.items ?? []).map((item): DraftChangeListRow => {
		const id = entryId(item.entry);
		const choice = choices.get(id);
		const entryName = item.entry.name;
		const suggestion = item.taken?.suggestion;
		const now = chosen.get(id);
		const deleted = taken.has(id);
		const withRemoval =
			now === undefined &&
			item.entry.op === "update" &&
			Object.keys(item.entry.patch).every((field) =>
				keptSeries
					.get(JSON.stringify([item.entry.type, item.entry.name]))
					?.has(field),
			);
		const emptied =
			now === undefined &&
			item.outcome !== "dropped" &&
			!needsChoice(item) &&
			!deleted &&
			!withRemoval;
		return {
			entry: now ?? item.entry,
			id: `${item.entry.op}/${id}`,
			detail: deleted
				? [t`deleted with what it refers to`]
				: withRemoval
					? [t`dropped with the series removal`]
					: emptied
						? [t`already so in ${on}`]
						: detail(item),
			muted:
				item.outcome === "dropped" || choice === "drop" || emptied || deleted,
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
					{canRename(item) && suggestion !== undefined && (
						<Toggle
							size="xs"
							className="border"
							aria-label={t`Use ${suggestion} for ${entryName}`}
							pressed={choice === "rename"}
							disabled={applying}
							onPressedChange={(pressed) => choose(id, "rename", pressed)}
						>
							{t`Use ${suggestion}`}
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

	const leftOutSeries = new Set(
		(rebase === undefined ? [] : seriesAfter(rebase, choices)).flatMap(
			(item) =>
				item.dropped === undefined && whyLeftOut(item, choices) === undefined
					? []
					: [seriesId(item.key)],
		),
	);
	const flagged = new Map(
		(rebase === undefined ? [] : seriesAfter(rebase, choices)).flatMap(
			(item) =>
				item.outcome === "flagged" && item.dropped === undefined
					? [[seriesId(item.key), item] as const]
					: [],
		),
	);
	const series: DraftChangeListSeries[] =
		read === undefined || rebase === undefined
			? []
			: changedSeries(seriesPart(read.planned)).flatMap(
					({ type, attribute, component }) => {
						const id = seriesId({ type, attribute, component });
						const item = flagged.get(id);
						const dropping = choices.get(id) === "drop";
						if (leftOutSeries.has(id) && !(dropping && item !== undefined))
							return [];
						if (item === undefined) return [{ type, attribute, component }];
						const note = dropping
							? t`dropped`
							: item.changed === "differs"
								? t`changed in ${on}`
								: t`may have changed in ${on}`;
						return [
							{
								type,
								attribute,
								component,
								note: item.removed ? t`removed · ${note}` : note,
								dropped: dropping,
								action: (
									<span className="flex shrink-0 gap-1">
										<Toggle
											size="xs"
											className="border data-pressed:border-brand data-pressed:bg-brand/10 data-pressed:font-semibold"
											aria-label={t`Keep ${attribute} of ${component}`}
											pressed={choices.get(id) === "keep"}
											disabled={applying}
											onPressedChange={(pressed) => choose(id, "keep", pressed)}
										>
											{t`Keep`}
										</Toggle>
										<Toggle
											size="xs"
											className="border data-pressed:border-brand data-pressed:bg-brand/10 data-pressed:font-semibold"
											aria-label={t`Drop ${attribute} of ${component}`}
											pressed={dropping}
											disabled={applying}
											onPressedChange={(pressed) => choose(id, "drop", pressed)}
										>
											{t`Drop`}
										</Toggle>
									</span>
								),
							},
						];
					},
				);

	const clashes = (rebase?.items ?? [])
		.filter((item) => !leftOut(item, choices.get(entryId(item.entry))))
		.flatMap((item) => {
			const entryName = item.entry.name;
			return [
				...conflictsOf(item).map((conflict) => {
					const field = conflict.field;
					const theirs = fieldValue(item.entry.type, field, conflict.theirs);
					return t`${entryName}.${field} was ${theirs} in ${on}; yours wins.`;
				}),
				...stillNamed(item.retargeted, choices).map(
					({ field, name: retargeted }) =>
						t`${entryName}.${field} now names ${on}'s ${retargeted}.`,
				),
				...danglingOf(item).map(
					({ field, name: dangling }) =>
						t`${entryName}.${field} names ${dangling}, which is not in ${on}.`,
				),
			];
		});

	const leftOutWords: Record<SeriesLeftOut, (count: number) => string> = {
		dropped: (count) =>
			plural(count, {
				one: "# series edit is left out: you dropped it.",
				other: "# series edits are left out: you dropped them.",
			}),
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
		"scalar-at-target": (count) =>
			plural(count, {
				one: "# series removal is left out: that value is no longer a series.",
				other:
					"# series removals are left out: those values are no longer series.",
			}),
		"create-dropped": (count) =>
			plural(count, {
				one: "# series edit is left out with the component it belongs to.",
				other:
					"# series edits are left out with the components they belong to.",
			}),
	};
	const seriesLeftOut = [
		...(taken.size === 0
			? []
			: [
					plural(taken.size, {
						one: "# new component is left out: it is deleted with what it refers to.",
						other:
							"# new components are left out: they are deleted with what they refer to.",
					}),
				]),
		...Array.from(
			rebase === undefined ? [] : seriesLeftOutCounts(rebase, choices),
			([why, count]) => leftOutWords[why](count),
		),
	];

	const apply = () => holdHandover(project, name, applyNow);

	const applyNow = async () => {
		if (!ready || rebase === undefined || read === undefined) return;
		onApplyingChange(true);
		setUnchecked(undefined);
		// Read so the grid can show the target's rows once written, of every type the
		// draft touches or the page holds at another version: a row the target removed
		// must not stay to be edited. The network is read after them: a version saved
		// during an earlier await would go unseen.
		const types = new Set([
			...read.planned.entries.map((each) => each.type),
			...heldElsewhere(queryClient, project, name, rebase.target),
		]);
		// Null where a read found the target retired: the network read below plans
		// afresh on what replaced it.
		const [series, rowReads] = await Promise.all([
			Promise.allSettled([
				queryClient.fetchQuery(
					componentSeriesQueryOptions(project, name, rebase.target),
				),
			]),
			Promise.allSettled(
				[...types].map(async (type) => ({
					type,
					...(await rowsAt(
						queryClient,
						{ project, name },
						type,
						rebase.target,
					)),
				})),
			),
		]);
		// Every read is inspected: a retirement must not hide another read's failure.
		const failures = [...series, ...rowReads].flatMap((each) =>
			each.status === "rejected" ? [each.reason as unknown] : [],
		);
		const failure = failures.find((error) => !isApiNotFound(error));
		if (failure !== undefined) {
			onApplyingChange(false);
			setUnchecked(
				problemOf(failure)?.detail ?? t`Could not read the current version.`,
			);
			return;
		}
		const landed =
			failures.length > 0
				? null
				: rowReads.flatMap((each) =>
						each.status === "fulfilled" ? [each.value] : [],
					);
		const current = await readCurrent(queryClient, project, name);
		if ("error" in current) {
			onApplyingChange(false);
			setUnchecked(current.error ?? t`Could not read the current version.`);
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
		if (landed === null) {
			onApplyingChange(false);
			setUnchecked(t`Could not read the current version.`);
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
		if (outcome === "refused") {
			toast.add({
				title: t`This browser would not store the moved changes.`,
				description: t`Your draft is as it was. Try again.`,
				type: "warning",
			});
		}
		if (outcome !== "stored") return;
		// The refusals answered the draft on the version it left.
		useSaveVersion.getState().refuse(draftKey(project, name), []);
		const after = await readCurrent(queryClient, project, name);
		const onTarget =
			!("error" in after) &&
			(after.version == null || after.version === rebase.target);
		// Rows are written only where the network is still on the target: the
		// invalidation below reads them again otherwise.
		// Rows read without their results go under the key without them, so the grid
		// never shows them as a version that holds none. Rows read with them also
		// replace a held list of names, so a reference picker offers none the target
		// removed.
		for (const { type, page, results } of onTarget ? landed : []) {
			queryClient.setQueryData(
				(results ? componentRowsQueryOptions : referenceRowsQueryOptions)(
					project,
					name,
					type,
				).queryKey,
				page,
			);
			if (!results) continue;
			const { outputs: _outputs, ...names } = page;
			queryClient.setQueryData(
				referenceRowsQueryOptions(project, name, type).queryKey,
				(held) => held && names,
			);
		}
		void invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
		track("changes_moved", { outcome: "moved", ...chosenOf(choices) });
		onDone();
		toast.add({
			title:
				next === undefined ? t`Nothing is left to save.` : t`Moved to ${on}`,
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
				<DialogTitle>{t`Move your changes to ${on}`}</DialogTitle>
				<DialogDescription>
					{behind === ""
						? t`The server said your draft is out of date, but ${on} is still the latest version.`
						: moved
							? `${now === undefined ? t`The new version was saved after your draft started.` : t`v${now} was saved after your draft started.`} ${oneBase ? drafted : behind}`
							: behind}{" "}
					{t`Moving copies them onto ${on}; where both changed the same field, yours wins.`}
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
					disabled={!ready}
					onRetry={() => void apply()}
				/>
			)}
			{(rows.length > 0 || series.length > 0) && (
				<DraftChangeList
					project={project}
					name={name}
					label={t`Changes to move`}
					rows={rows}
					series={{ label: t`Series to move`, rows: series }}
				/>
			)}
			{/* Mounted while empty, so a choice that leaves series out is announced. */}
			<div
				role="status"
				aria-label={t`Left out`}
				className={
					seriesLeftOut.length > 0
						? "rounded-md border border-border px-3 py-2 text-foreground-secondary text-sm"
						: "sr-only"
				}
			>
				{seriesLeftOut.map((sentence) => (
					<p key={sentence}>{sentence}</p>
				))}
			</div>
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={applying}
					onClick={onCancel}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="button"
					size="lg"
					disabled={!ready}
					onClick={() => void apply()}
				>
					{t`Move to ${on}`}
				</Button>
			</DialogFooter>
		</>
	);
}

// A fetch of the same key would join a read begun before the rows, which can answer
// with a version older than one saved since.
async function readCurrent(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<
	{ version: string | null | undefined } | { error: string | undefined }
> {
	await queryClient.cancelQueries({
		queryKey: getGetNetworkQueryKey(project, name),
		exact: true,
	});
	return queryClient
		.fetchQuery({ ...getGetNetworkQueryOptions(project, name), staleTime: 0 })
		.then(
			(network) => ({ version: network.version_id }),
			(error: unknown) => ({ error: problemOf(error)?.detail }),
		);
}

// The types whose current rows, or names alone, the cache holds at a version other
// than `target`.
function heldElsewhere(
	queryClient: QueryClient,
	project: string,
	name: string,
	target: string,
): string[] {
	const [prefix] = getListComponentsQueryKey(project, name, "");
	return queryClient
		.getQueryCache()
		.findAll({
			predicate: ({ queryKey: [path] }) =>
				typeof path === "string" &&
				path.startsWith(prefix) &&
				!path.slice(prefix.length).includes("/"),
		})
		.map(({ queryKey: [path] }) => String(path).slice(prefix.length))
		.filter((type) =>
			[componentRowsQueryOptions, referenceRowsQueryOptions].some((options) => {
				const held = queryClient.getQueryData(
					options(project, name, type).queryKey,
				);
				return held !== undefined && held.version_id !== target;
			}),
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
