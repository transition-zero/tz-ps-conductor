import { ArrowCounterClockwiseIcon, PlayIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	editComponentsWithJson,
	getListComponentsQueryKey,
	useEditComponentsWithJson,
} from "@tz-ps-composer/sdk/generated/components/components";
import {
	getGetNetworkQueryKey,
	getGetNetworkSeriesIndexQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { cn } from "cn";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { FieldControl, FieldMessage } from "#/features/forms/field-message";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { track } from "#/features/product-tips/track";
import { changedSeries } from "#/features/series/series-draft";
import { saveSeriesDraftAfter } from "#/features/series/series-draft-save";
import { useSeriesDraft } from "#/features/series/series-draft-store";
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
import { Textarea } from "#/ui/components/textarea";
import { changeDetails } from "../change-details";
import { ChangeList, ChangeRow, referrersLabel } from "../change-list";
import { type BatchRefusal, mapBatchProblem } from "../draft/batch-problem";
import {
	type Draft,
	type EntryKey,
	entryId,
	findEntry,
	type IncomingField,
	revertEntry,
	sameKey,
	toBatch,
} from "../draft/draft";
import { updateDraft, writeDraft } from "../draft/store";
import type { RunOptions } from "../draft-dialogs";
import { useComponentsEditor } from "../editor-context";
import { readIncomingFields } from "../incoming";
import { type TypeMaps, typeNameOf } from "../type-label";
import { removedDifference, toastFollowing, toastSaved } from "./saved-toast";
import { suggestTitle } from "./suggest-title";
import { trackSavedComponents } from "./track-saved";

type Outcome =
	| {
			kind: "refused";
			draft: Draft;
			refusals: BatchRefusal[];
			form?: string;
			title?: string;
	  }
	| { kind: "failed"; draft: Draft; message: string; title?: string };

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
}: {
	project: string;
	network: string;
	framework: string;
	draft: Draft;
	types: TypeMaps;
	onClose: () => void;
	onRefused: (refusals: BatchRefusal[]) => void;
	onGoTo: (refusal: BatchRefusal) => void;
	onStale: () => void;
	// Offers Save and run beside Save only, called with the version once it is saved.
	// It must not reject: a rejection would leave the saved version's draft showing.
	run?: (version: string) => Promise<void>;
	runOptions?: RunOptions;
}) {
	const queryClient = useQueryClient();
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	const { clearRefusal } = useComponentsEditor();
	const seriesDraft = useSeriesDraft(project, network)?.draft;
	const followingSeries =
		seriesDraft?.baseVersion === draft.baseVersion
			? changedSeries(seriesDraft).length
			: 0;
	const [title, setTitle] = useState(() => suggestTitle(draft, typeNames));
	const [description, setDescription] = useState("");
	const [outcome, setOutcome] = useState<Outcome>();
	const [settling, setSettling] = useState(false);
	// isPending reaches React a tick after mutateAsync, so a second click can land first.
	const sending = useRef(false);
	const [expanded, setExpanded] = useState<string>();
	const changesHeading = useId();
	const solveHeading = useId();
	const save = useEditComponentsWithJson({
		mutation: {
			mutationFn: ({ project, name, data }) =>
				editComponentsWithJson(project, name, data, {
					headers: { "If-Match": `"${draft.baseVersion}"` },
				}),
		},
	});
	const busy = save.isPending || settling;
	const { sources } = toBatch(draft, title, description);
	const refusals = outcome?.kind === "refused" ? outcome.refusals : [];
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

	const send = async (andRun: boolean) => {
		const { batch, sources: sent } = toBatch(draft, title.trim(), description);
		let written: Awaited<ReturnType<typeof editComponentsWithJson>>;
		try {
			written = await save.mutateAsync({ project, name: network, data: batch });
		} catch (error) {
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
				onStale();
				return;
			}
			const mapped = mapBatchProblem(problem, sent, draft, tokens);
			if (mapped.refusals.length === 0) {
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
				form: mapped.form,
				title: mapped.title,
			});
			return;
		}
		trackSavedComponents(draft);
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
		const following = await saveSeriesDraftAfter(
			queryClient,
			{ project, name: network, framework },
			draft.baseVersion,
			written.version_id,
			typeNames,
		);
		if (andRun && run !== undefined) {
			await run(
				following?.kind === "saved" ? following.version : written.version_id,
			);
		}
		writeDraft(project, network, undefined);
		const versions = isHistoryKept
			? await queryClient
					.fetchQuery(getListNetworkVersionsQueryOptions(project, network))
					.then(
						(listed) => listed.items,
						() => undefined,
					)
			: undefined;
		const versionName = (id: string) => {
			if (!isHistoryKept) {
				return "the current version";
			}
			const number = findVersion(versions ?? [], id)?.version_number;
			return number === undefined ? undefined : `v${number}`;
		};
		toastSaved(
			versionName(written.version_id),
			written.warnings,
			removedDifference(draft, written.removed, typeNames),
		);
		if (following !== undefined) {
			toastFollowing(
				following,
				following.kind === "saved" ? versionName(following.version) : undefined,
			);
		}
		setSettling(false);
		onClose();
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
						{run === undefined ? "Save a new version" : "Save and run"}
					</DialogTitle>
					<DialogDescription>
						{outcome === undefined
							? `${draft.entries.length === 1 ? "One change becomes" : `${draft.entries.length} changes become`} one version of ${network}${run === undefined ? "" : ", then that version is solved"}.`
							: "Nothing was saved. Your draft is kept."}
					</DialogDescription>
				</DialogHeader>
				{outcome?.kind === "failed" && (
					<Alert variant="destructive">
						<p>{outcome.message}</p>
					</Alert>
				)}
				{outcome?.kind === "refused" && (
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
					<Textarea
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
													{typeNameOf(typeNames, referrer.type)} {referrer.name}
												</li>
											))}
										</ul>
									)}
								</ChangeRow>
							);
						})}
					</ChangeList>
					{followingSeries > 0 && (
						<p className="text-muted-foreground text-sm">
							Then {plural(followingSeries, "series", "series")} from your
							series draft {followingSeries === 1 ? "is" : "are"} saved as the
							next version.
						</p>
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
