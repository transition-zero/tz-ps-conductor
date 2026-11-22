import { ArrowCounterClockwiseIcon, PlayIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	editComponentsWithFormData,
	editComponentsWithJson,
	getListComponentsQueryKey,
} from "@tz-ps-conductor/sdk/generated/components/components";
import type { RemovedComponent } from "@tz-ps-conductor/sdk/generated/model/removedComponent";
import type { SeriesPatch } from "@tz-ps-conductor/sdk/generated/model/seriesPatch";
import type { WriteWarning } from "@tz-ps-conductor/sdk/generated/model/writeWarning";
import {
	getGetNetworkQueryKey,
	getGetNetworkSeriesIndexQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
	updateNetworkSeries,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { cn } from "cn";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { DescriptionTextarea } from "#/features/forms/description-textarea";
import { FieldControl, FieldMessage } from "#/features/forms/field-message";
import {
	type Problem,
	problemSlug,
	readProblem,
} from "#/features/forms/problem";
import { track } from "#/features/product-tips/track";
import { changedSeries } from "#/features/series/series-draft";
import {
	draftPatch,
	draftVersionText,
	locateSeries,
	type SeriesKey,
} from "#/features/series/series-draft-save";
import { ifMatch, settle } from "#/features/series/series-write";
import { trackSeriesWritten } from "#/features/series/track-series";
import { findVersion } from "#/features/versions/version-label";
import { plural } from "#/lib/format-number";
import { invalidateAll } from "#/lib/invalidate-all";
import { Alert } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import { SectionLabel } from "#/ui/components/page-header";
import { changeDetails } from "../change-details";
import {
	ChangeList,
	ChangeRow,
	referrersLabel,
	SeriesChangeList,
} from "../change-list";
import { type BatchRefusal, mapBatchProblem } from "../draft/batch-problem";
import {
	type EntryKey,
	entryId,
	findEntry,
	type IncomingField,
	revertEntry,
	sameKey,
	toBatch,
} from "../draft/draft";
import {
	afterBatch,
	type DraftRecord,
	seriesAfterBatch,
	seriesPart,
} from "../draft/record";
import { clearSaved, updateDraft } from "../draft/store";
import type { RunOptions } from "../draft-dialogs";
import { useComponentsEditor } from "../editor-context";
import { readIncomingFields } from "../incoming";
import { type TypeMaps, typeNameOf } from "../type-label";
import { removedDifference, toastSaved } from "./saved-toast";
import { suggestTitle } from "./suggest-title";
import { trackSavedComponents } from "./track-saved";

interface SeriesRefusal extends SeriesKey {
	message: string;
}

type Outcome =
	| {
			kind: "refused";
			draft: DraftRecord;
			refusals: BatchRefusal[];
			series: SeriesRefusal[];
			form?: string;
			title?: string;
	  }
	| { kind: "failed"; draft: DraftRecord; message: string; title?: string };

interface Written {
	version_id: string;
	// False where the series route found nothing to change.
	created?: boolean;
	warnings: readonly WriteWarning[];
	removed: readonly RemovedComponent[];
}

const sameSeries = (a: SeriesKey, b: SeriesKey) =>
	a.type === b.type &&
	a.attribute === b.attribute &&
	a.component === b.component;

// The errors that locate a series the save sent, and the problem left without them.
function splitSeries(
	problem: Problem,
	sent: readonly SeriesKey[],
	tokens: ReadonlyMap<string, string>,
): { series: SeriesRefusal[]; rest: Problem | undefined } {
	const series: SeriesRefusal[] = [];
	const others = (problem.errors ?? []).filter(({ location, message }) => {
		const key = locateSeries(location, tokens);
		if (key === undefined || !sent.some((each) => sameSeries(each, key))) {
			return true;
		}
		series.push({ ...key, message });
		return false;
	});
	return {
		series,
		rest:
			series.length > 0 && others.length === 0
				? undefined
				: { ...problem, errors: others },
	};
}

function becomes(changes: number, series: number): string {
	const subject = [
		changes === 0
			? undefined
			: changes === 1
				? "One change"
				: `${changes} changes`,
		series === 0 ? undefined : plural(series, "series", "series"),
	]
		.filter((part) => part !== undefined)
		.join(" and ");
	return `${subject} ${changes + series === 1 ? "becomes" : "become"}`;
}

const lowerFirst = (text: string) =>
	text.charAt(0).toLowerCase() + text.slice(1);

export function SaveVersionDialog({
	project,
	network,
	framework,
	draft,
	types: { names: typeNames, tokens },
	onClose,
	onRefused,
	onGoTo,
	onStale,
	run,
	runOptions,
	heading,
	onSaved,
}: {
	project: string;
	network: string;
	framework: string;
	draft: DraftRecord;
	types: TypeMaps;
	onClose: () => void;
	onRefused: (refusals: BatchRefusal[]) => void;
	onGoTo: (refusal: BatchRefusal) => void;
	onStale: () => void;
	// Offers Save and run beside Save only, called with the version once it is saved.
	// It must not reject: a rejection would leave the saved version's draft showing.
	run?: (version: string) => Promise<void>;
	runOptions?: RunOptions;
	heading?: string;
	// Called once the dialog closes, with the version the save left current and the
	// draft it saved.
	onSaved?: (version: string, saved: DraftRecord) => void;
}) {
	const queryClient = useQueryClient();
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	const { clearRefusal } = useComponentsEditor();
	const series = seriesPart(draft);
	const saved = series && seriesAfterBatch(series, draft);
	const listed = changedSeries(saved);
	const [title, setTitle] = useState(() => {
		const components = suggestTitle(draft, typeNames);
		const edited =
			saved === undefined || listed.length === 0
				? ""
				: draftVersionText(saved, typeNames).title;
		return components === ""
			? edited
			: edited === ""
				? components
				: `${components}; ${lowerFirst(edited)}`;
	});
	const [description, setDescription] = useState("");
	const [outcome, setOutcome] = useState<Outcome>();
	const [settling, setSettling] = useState(false);
	// isPending reaches React a tick after mutateAsync, so a second click can land first.
	const sending = useRef(false);
	const [expanded, setExpanded] = useState<string>();
	const changesHeading = useId();
	const solveHeading = useId();
	// A draft of series alone is written by the series route, since a batch holds at
	// least one operation.
	const save = useMutation({
		mutationFn: async ({
			batch,
			patch,
		}: {
			batch: ReturnType<typeof toBatch>["batch"];
			patch: SeriesPatch | undefined;
		}): Promise<Written> => {
			const headers = ifMatch(draft.baseVersion);
			if (batch.operations.length === 0) {
				const written = await updateNetworkSeries(
					project,
					network,
					patch ?? {},
					{
						title: batch.title,
						description: batch.description,
					},
					{ headers },
				);
				return {
					version_id: written.version_id,
					created: written.created,
					warnings: [],
					removed: [],
				};
			}
			return patch === undefined
				? editComponentsWithJson(project, network, batch, { headers })
				: editComponentsWithFormData(
						project,
						network,
						{ batch, series: patch },
						{ headers },
					);
		},
	});
	const busy = save.isPending || settling;
	const { sources } = toBatch(draft, title, description);
	const refusals = outcome?.kind === "refused" ? outcome.refusals : [];
	const seriesRefused = outcome?.kind === "refused" ? outcome.series : [];
	const titleProblem = outcome?.title;
	const unchangedSinceRefusal =
		outcome !== undefined &&
		outcome.kind !== "failed" &&
		outcome.draft === draft;

	const submit = async (andRun: boolean) => {
		if (sending.current || (andRun && runOptions?.check() === false)) {
			return;
		}
		sending.current = true;
		try {
			await send(andRun);
		} finally {
			sending.current = false;
		}
	};

	// The network is read again, so the draft bar shows the draft stale.
	const stale = () => {
		void queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey(project, network),
		});
		onStale();
	};

	const send = async (andRun: boolean) => {
		const { batch, sources: sent } = toBatch(draft, title.trim(), description);
		let patch: SeriesPatch | undefined;
		if (series !== undefined) {
			setSettling(true);
			try {
				const built = await draftPatch(
					queryClient,
					{ project, name: network, framework },
					series,
					draft,
				);
				if ("stale" in built) {
					stale();
					return;
				}
				if ("problems" in built) {
					setOutcome({
						kind: "failed",
						draft,
						message: built.problems.join(" "),
					});
					return;
				}
				patch =
					Object.keys(built.patch).length === 0
						? undefined
						: afterBatch(built.patch, draft);
			} catch (error) {
				setOutcome({
					kind: "failed",
					draft,
					message:
						readProblem(error)?.detail ?? "Could not read the series to save.",
				});
				return;
			} finally {
				setSettling(false);
			}
		}
		let written: Written | undefined;
		if (patch !== undefined || batch.operations.length > 0) {
			try {
				written = await save.mutateAsync({ batch, patch });
			} catch (error) {
				refuse(error, sent);
				return;
			}
		}
		trackSavedComponents(draft);
		if (patch !== undefined) {
			trackSeriesWritten("series_edited", Object.keys(patch));
		}
		setSettling(true);
		// Every type, not just those sent: a rename rewrites the saved references to it
		// in other types, and a cascade removes their components.
		await invalidateAll(queryClient, [
			getGetNetworkQueryKey(project, network),
			getListNetworkVersionsQueryKey(project, network),
			getListNetworksQueryKey(project),
			getGetNetworkSeriesIndexQueryKey(project, network),
			...[...typeNames.keys()].map((type) =>
				getListComponentsQueryKey(project, network, type),
			),
		]);
		if (patch !== undefined) {
			await settle(queryClient, { project, name: network });
		}
		const version = written?.version_id ?? draft.baseVersion;
		if (andRun && run !== undefined) {
			await run(version);
		}
		clearSaved(project, network, draft);
		if (written === undefined || written.created === false) {
			toast("Nothing changed.");
		} else {
			const versions = isHistoryKept
				? await queryClient
						.fetchQuery(getListNetworkVersionsQueryOptions(project, network))
						.then(
							(listed) => listed.items,
							() => undefined,
						)
				: undefined;
			const number = findVersion(versions ?? [], version)?.version_number;
			toastSaved(
				!isHistoryKept
					? "the current version"
					: number === undefined
						? undefined
						: `v${number}`,
				written.warnings,
				removedDifference(draft, written.removed, typeNames),
			);
		}
		setSettling(false);
		onClose();
		onSaved?.(version, draft);
	};

	const refuse = (error: unknown, sent: readonly EntryKey[]) => {
		const problem = readProblem(error);
		if (problem === undefined) {
			setOutcome({
				kind: "failed",
				draft,
				message: "Could not save the version. Try again.",
			});
			return;
		}
		if (problem.status === 422 || problem.status === 409) {
			track("save_refused", {
				what: "components",
				reason: problemSlug(problem),
			});
		}
		const slug = problemSlug(problem);
		if (slug === "precondition-failed" || slug === "version-conflict") {
			stale();
			return;
		}
		const { series: refusedSeries, rest } = splitSeries(
			problem,
			listed,
			tokens,
		);
		const mapped: ReturnType<typeof mapBatchProblem> =
			rest === undefined
				? { refusals: [] }
				: mapBatchProblem(rest, sent, draft, tokens);
		if (mapped.refusals.length === 0 && refusedSeries.length === 0) {
			setOutcome({
				kind: "failed",
				draft,
				message: mapped.form ?? problem.detail,
				title: mapped.title,
			});
			return;
		}
		onRefused(mapped.refusals);
		setOutcome({
			kind: "refused",
			draft,
			refusals: mapped.refusals,
			series: refusedSeries,
			form: mapped.form,
			title: mapped.title,
		});
	};

	const revert = async (key: EntryKey) => {
		const entry = findEntry(draft, key);
		const renamed = entry?.op === "update" && "name" in entry.patch;
		let incoming: IncomingField[] = [];
		try {
			incoming = renamed
				? await readIncomingFields(queryClient, framework, key.type, tokens)
				: [];
		} catch (error) {
			toast.error(
				readProblem(error)?.detail ?? "Could not read what refers to it.",
			);
			return;
		}
		clearRefusal(key.type, key.name);
		updateDraft(project, network, draft.baseVersion, (current) =>
			revertEntry(current, key, incoming),
		);
	};

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !busy) {
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-xl" showCloseButton={!busy}>
				<DialogHeader>
					<DialogTitle>
						{heading ??
							(run === undefined ? "Save a new version" : "Save and run")}
					</DialogTitle>
					<DialogDescription>
						{outcome === undefined
							? `${becomes(draft.entries.length, listed.length)} one version of ${network}${run === undefined ? "" : ", then that version is solved"}.`
							: "Nothing was saved. Your draft is kept."}
					</DialogDescription>
				</DialogHeader>
				{outcome?.kind === "failed" && (
					<Alert variant="destructive">
						<p>{outcome.message}</p>
					</Alert>
				)}
				{outcome?.kind === "refused" &&
					(outcome.refusals.length > 0 || outcome.form !== undefined) && (
						<Alert variant="destructive" className="gap-1">
							{outcome.refusals.map((refusal) => (
								<div
									key={`${entryId(refusal.entry)}-${refusal.field}-${refusal.message}`}
								>
									<p className="font-medium">
										{refusal.operation !== undefined &&
											`operations[${refusal.operation}] · `}
										{typeNameOf(typeNames, refusal.entry.type)}{" "}
										{refusal.entry.name}
									</p>
									<p className="font-mono text-xs">
										{refusal.field === undefined
											? refusal.message
											: `${refusal.field}: ${refusal.message}`}
									</p>
								</div>
							))}
							{outcome.form !== undefined && <p>{outcome.form}</p>}
						</Alert>
					)}
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="version-title">Title</Label>
					<FieldControl error={titleProblem}>
						<Input
							id="version-title"
							value={title}
							disabled={busy}
							onChange={(event) => setTitle(event.target.value)}
						/>
					</FieldControl>
					<FieldMessage description="Suggested from your changes; overwrite it to say why." />
				</div>
				<div className="flex flex-col gap-1.5">
					<div className="flex items-baseline justify-between">
						<Label htmlFor="version-description">Description</Label>
						<span className="text-muted-foreground text-xs">optional</span>
					</div>
					<DescriptionTextarea
						id="version-description"
						value={description}
						disabled={busy}
						placeholder="What changed and why"
						onChange={(event) => setDescription(event.target.value)}
					/>
				</div>
				{run !== undefined && runOptions !== undefined && (
					<section
						aria-labelledby={solveHeading}
						className="flex flex-col gap-1.5"
					>
						<SectionLabel
							id={solveHeading}
							render={(props) => <h3 {...props} />}
						>
							Solve options
						</SectionLabel>
						{runOptions.fields}
					</section>
				)}
				<section
					aria-labelledby={changesHeading}
					className="flex flex-col gap-1.5"
				>
					<SectionLabel
						id={changesHeading}
						render={(props) => <h3 {...props} />}
					>
						Changes
					</SectionLabel>
					{sources.length > 0 && (
						<ChangeList>
							{sources.map((key) => {
								const entry = findEntry(draft, key);
								if (entry === undefined) {
									return null;
								}
								const id = entryId(key);
								const refused = refusals.filter((refusal) =>
									sameKey(refusal.entry, key),
								);
								return (
									<ChangeRow
										key={id}
										entry={entry}
										typeNames={typeNames}
										className={cn(refused.length > 0 && "bg-destructive/10")}
										details={
											refused.length > 0 ? (
												<span className="text-destructive">
													{refused
														.map((refusal) => refusal.field ?? "change")
														.join(", ")}{" "}
													— refused
												</span>
											) : entry.op === "delete" && entry.cascade ? (
												<button
													type="button"
													aria-expanded={expanded === id}
													className="underline decoration-dotted underline-offset-2 hover:text-foreground"
													onClick={() =>
														setExpanded(expanded === id ? undefined : id)
													}
												>
													{referrersLabel(entry.referrers.length)}
												</button>
											) : (
												changeDetails(entry)
											)
										}
									>
										{refused[0] !== undefined && (
											<Button
												variant="link"
												size="sm"
												className="h-auto p-0 dark:text-foreground"
												onClick={() =>
													refused[0] !== undefined && onGoTo(refused[0])
												}
											>
												Go to cell
											</Button>
										)}
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Revert ${typeNameOf(typeNames, key.type)} ${key.name}`}
											title="Revert"
											disabled={busy}
											onClick={() => void revert(key)}
										>
											<ArrowCounterClockwiseIcon />
										</Button>
										{entry.op === "delete" && expanded === id && (
											<ul
												aria-label={`Referrers of ${typeNameOf(typeNames, key.type)} ${key.name}`}
												className="basis-full ps-14 font-mono text-muted-foreground text-xs"
											>
												{entry.referrers.map((referrer) => (
													<li key={entryId(referrer)}>
														{typeNameOf(typeNames, referrer.type)}{" "}
														{referrer.name}
													</li>
												))}
											</ul>
										)}
									</ChangeRow>
								);
							})}
						</ChangeList>
					)}
					{listed.length > 0 && (
						<SeriesChangeList
							aria-label="Series to save"
							series={listed}
							typeNames={typeNames}
							messagesOf={(each) =>
								seriesRefused
									.filter((refusal) => sameSeries(refusal, each))
									.map((refusal) => refusal.message)
							}
						/>
					)}
				</section>
				<DialogFooter>
					<Button variant="outline" disabled={busy} onClick={onClose}>
						Keep editing
					</Button>
					<Button
						variant={run === undefined ? "default" : "outline"}
						disabled={busy || title.trim() === "" || unchangedSinceRefusal}
						onClick={() => void submit(false)}
					>
						{run === undefined ? "Save version" : "Save only"}
					</Button>
					{run !== undefined && (
						<Button
							disabled={busy || title.trim() === "" || unchangedSinceRefusal}
							onClick={() => void submit(true)}
						>
							<PlayIcon weight="fill" />
							Save and run
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
