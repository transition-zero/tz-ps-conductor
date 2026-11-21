import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
	editComponentsWithFormData,
	editComponentsWithJson,
} from "@tz-ps-conductor/sdk/generated/components/components";
import type {
	ComponentBatch,
	SeriesPatch,
	WriteWarning,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworksQueryKey,
	updateNetworkSeries,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type Draft,
	type EntryKey,
	emptyDraft,
	toBatch,
} from "@/features/drafts/draft";
import {
	afterBatch,
	componentPart,
	type DraftRecord,
	restsOn,
	seriesPart,
} from "@/features/drafts/record";
import type { SeriesDraft } from "@/features/drafts/series-draft";
import {
	clearSaved,
	draftKey,
	draftsSettled,
	readDraftRecord,
} from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import {
	type OpenedSave,
	useSaveVersion,
} from "@/features/drafts/use-save-version";
import {
	type BatchRefusal,
	changeCount,
	draftPatch,
	mapBatchProblem,
	suggestTitle,
} from "@/features/drafts/utils";
import {
	isStale,
	typeLabel,
	typeSingularLabel,
} from "@/features/networks/utils";
import { FloatingField } from "@/features/runs/floating-field";
import { type Post, SolveForm } from "@/features/runs/solve-form";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldError } from "@/ui/field";
import { PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

// `draft` and `series` are the parts the refused save was given, compared by identity
// to tell whether either has changed since.
type Outcome =
	| {
			kind: "refused";
			draft: Draft | undefined;
			series: SeriesDraft | undefined;
			refusals: BatchRefusal[];
			form?: string[];
	  }
	| { kind: "failed"; messages: string[] };

// A batch holds at least one operation, so a draft of series alone is written by the
// series route, with the batch's title and description.
type Write =
	| { route: "batch"; batch: ComponentBatch; series: SeriesPatch | undefined }
	| { route: "series"; batch: ComponentBatch; series: SeriesPatch };

const SHOWN_WARNINGS = 5;

const isOpen = (opened: OpenedSave | null): opened is OpenedSave =>
	opened !== null && useSaveVersion.getState().network === opened;

export function SaveVersionDialog() {
	const network = useSaveVersion((state) => state.network);
	const [busy, setBusy] = useState(false);
	const [solving, setSolving] = useState(false);
	const [shown, setShown] = useState(network);
	if (shown !== network) {
		setShown(network);
		setBusy(false);
		setSolving(false);
	}
	const locked = busy || solving;
	// Each acts only while the dialog that sent is open, so a late answer cannot unlock
	// or close another.
	const onBusyChange = useCallback(
		(next: boolean) => {
			if (isOpen(network)) setBusy(next);
		},
		[network],
	);
	const onSolvingChange = useCallback(
		(next: boolean) => {
			if (isOpen(network)) setSolving(next);
		},
		[network],
	);
	const onDone = useCallback(() => {
		if (network !== null) useSaveVersion.getState().close(network);
	}, [network]);
	return (
		<Dialog
			open={network !== null}
			onOpenChange={(next) => {
				if (!next && !locked) onDone();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!locked}>
				{network && (
					<SaveVersionDialogBody
						key={`${network.project}/${network.name}/${network.solve}`}
						project={network.project}
						name={network.name}
						solve={network.solve}
						busy={busy}
						onBusyChange={onBusyChange}
						onSolvingChange={onSolvingChange}
						onDone={onDone}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SaveVersionDialogBody({
	project,
	name,
	solve,
	busy,
	onBusyChange,
	onSolvingChange,
	onDone,
}: {
	project: string;
	name: string;
	solve: boolean;
	busy: boolean;
	onBusyChange: (busy: boolean) => void;
	onSolvingChange: (solving: boolean) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const record = useDraftRecord(project, name);
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const framework = network.data?.framework ?? "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const currentId = network.data?.version_id ?? "";
	const current = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, currentId),
		enabled: currentId !== "",
	});
	const names = useMemo(
		() =>
			new Map(
				(types.data?.items ?? []).map((each) => [
					each.url_token,
					each.component_type,
				]),
			),
		[types.data],
	);
	const draft = componentPart(record);
	const series = seriesPart(record);
	const form = useForm({
		defaultValues: { title: undefined as string | undefined, description: "" },
	});
	const typed = useStore(form.store, (state) => state.values.title);
	// What the save sent, kept once it landed: the draft it cleared no longer says.
	const [landed, setLanded] = useState<{ title: string; count: number }>();
	const title = landed?.title ?? typed ?? suggestTitle(draft, series, names);
	const [describing, setDescribing] = useState(false);
	const [titleProblem, setTitleProblem] = useState<string>();
	const [outcome, setOutcome] = useState<Outcome>();
	const post = useRef<Post>({ key: crypto.randomUUID() });
	const sending = useRef(false);
	// Set once the save landed, so a solve that failed after it solves that version
	// when tried again rather than saving a second time.
	const saved = useRef<string>(undefined);
	const count = landed?.count ?? changeCount(record);
	const failed = t`Could not save the version. Try again.`;

	// A draft another tab discards while the save is sent waits for its answer.
	useEffect(() => {
		if (record === undefined && saved.current === undefined && !sending.current)
			onDone();
	}, [record, onDone]);

	const refuse = async (
		error: unknown,
		sources: readonly EntryKey[],
		sent: Draft,
		sentSeries: SeriesPatch | undefined,
		parts: { draft: Draft | undefined; series: SeriesDraft | undefined },
	) => {
		const problem = problemOf(error);
		if (problem === null || problem === undefined) {
			setOutcome({ kind: "failed", messages: [failed] });
			return;
		}
		// A location by type and name is read through the type list.
		const typeList =
			framework === ""
				? undefined
				: await queryClient
						.ensureQueryData(
							getListFrameworkComponentTypesQueryOptions(framework),
						)
						.catch(() => undefined);
		const tokens = new Map(
			(typeList?.items ?? []).map((each) => [
				each.component_type,
				each.url_token,
			]),
		);
		const mapped = mapBatchProblem(problem, sources, sent, tokens, sentSeries);
		// Go to cell opens the Components route, which cannot load without the type list.
		if (typeList === undefined) {
			const messages = problem.errors?.length
				? problem.errors.map((each) => each.message)
				: [problem.detail || failed];
			setOutcome({ kind: "failed", messages: [...new Set(messages)] });
			return;
		}
		setTitleProblem(mapped.title);
		if (mapped.refusals.length === 0) {
			setOutcome(
				mapped.title !== undefined && mapped.form === undefined
					? undefined
					: {
							kind: "failed",
							messages: mapped.form ?? [problem.detail || failed],
						},
			);
			return;
		}
		if (readDraftRecord(project, name) !== undefined) {
			useSaveVersion
				.getState()
				.refuse(draftKey(project, name), mapped.refusals);
		}
		setOutcome({
			kind: "refused",
			...parts,
			refusals: mapped.refusals,
			form: mapped.form,
		});
	};

	const clearDraft = async (sentRecord: DraftRecord) => {
		if ((await clearSaved(project, name, sentRecord)) !== "refused") return;
		toast.add({
			title: t`The draft was not cleared.`,
			description: t`The version saved, but this browser kept the old draft. Discard it if it comes back.`,
			type: "warning",
		});
	};

	const save = async (): Promise<string | undefined> => {
		if (saved.current !== undefined) return saved.current;
		if (record === undefined || sending.current) return undefined;
		sending.current = true;
		onBusyChange(true);
		// A rename still reading what names it lands in the draft first, so the batch
		// carries it.
		await draftsSettled();
		const settled = readDraftRecord(project, name);
		if (settled === undefined) {
			sending.current = false;
			onBusyChange(false);
			onDone();
			return undefined;
		}
		const parts = {
			draft: componentPart(settled),
			series: seriesPart(settled),
		};
		const sent = parts.draft ?? emptyDraft(settled.baseVersion);
		const { batch, sources } = toBatch(
			sent,
			(
				form.state.values.title ??
				suggestTitle(parts.draft, parts.series, names)
			).trim(),
			form.state.values.description,
		);
		const fail = (messages: string[]) => {
			setOutcome({ kind: "failed", messages });
			sending.current = false;
			onBusyChange(false);
			return undefined;
		};
		const stale = () =>
			fail([t`The network version changed. Your draft is kept.`]);
		const movedOn = async () => {
			const latest = await queryClient
				.fetchQuery({
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
				})
				.catch(() => undefined);
			return latest !== undefined && latest.version_id !== settled.baseVersion;
		};
		if (!restsOn(settled, settled.baseVersion)) return stale();
		// Keyed as the draft is, to mark what the save sent; `patch` is keyed as the
		// batch leaves the components.
		let sentSeries: SeriesPatch | undefined;
		let patch: SeriesPatch | undefined;
		if (parts.series !== undefined) {
			let built: Awaited<ReturnType<typeof draftPatch>>;
			try {
				built = await draftPatch(
					queryClient,
					{ project, name, framework },
					parts.series,
					parts.draft,
				);
			} catch (error) {
				// A read at a base version that is gone fails as not found.
				if (isApiNotFound(error) && (await movedOn())) return stale();
				return fail([
					problemOf(error)?.detail || t`Could not read the series to save.`,
				]);
			}
			if ("stale" in built) return stale();
			if ("problems" in built) return fail(built.problems);
			if (Object.keys(built.patch).length > 0) {
				sentSeries = built.patch;
				patch =
					parts.draft === undefined
						? built.patch
						: afterBatch(built.patch, parts.draft);
			}
		}
		const nothingChanged = async () => {
			saved.current = settled.baseVersion;
			setLanded({ title: batch.title ?? title, count: changeCount(settled) });
			setOutcome(undefined);
			setTitleProblem(undefined);
			await clearDraft(settled);
			useSaveVersion.getState().refuse(draftKey(project, name), []);
			toast.add({ title: t`Nothing changed.`, type: "success" });
			return settled.baseVersion;
		};
		const write: Write | undefined =
			batch.operations.length > 0
				? { route: "batch", batch, series: patch }
				: patch === undefined
					? undefined
					: { route: "series", batch, series: patch };
		try {
			if (write === undefined) {
				if (await movedOn()) return stale();
				return await nothingChanged();
			}
			const written = await send(write, settled.baseVersion);
			// The current version back means the save changed nothing; a newer one without
			// a new version means another writer already made this change.
			if (written.version_id === settled.baseVersion)
				return await nothingChanged();
			if (!written.created) return stale();
			saved.current = written.version_id;
			setLanded({ title: batch.title ?? title, count: changeCount(settled) });
			setOutcome(undefined);
			setTitleProblem(undefined);
			await Promise.all([
				invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]),
				queryClient.invalidateQueries({
					queryKey: getListNetworksQueryKey(project),
				}),
			]);
			// What is left of the draft stays on its base, to be re-applied.
			await clearDraft(settled);
			useSaveVersion.getState().refuse(draftKey(project, name), []);
			const number = await queryClient
				.fetchQuery(
					getGetNetworkVersionQueryOptions(project, name, written.version_id),
				)
				.then(
					(version) => version.version_number,
					() => undefined,
				);
			const warned = written.warnings.slice(0, SHOWN_WARNINGS);
			const more = written.warnings.length - warned.length;
			toast.add({
				title:
					number === undefined
						? t`Saved a new version`
						: t`Saved v${i18n.number(number)}`,
				description:
					warned.length === 0 ? (
						batch.title
					) : (
						<>
							<span className="block">{batch.title}</span>
							{warned.map((warning) => (
								<span
									key={`${warning.location}/${warning.message}`}
									className="block"
								>
									{`${warning.location}: ${warning.message}`}
								</span>
							))}
							{more > 0 && (
								<span className="block">{t`and ${i18n.number(more)} more`}</span>
							)}
						</>
					),
				type: warned.length === 0 ? "success" : "warning",
			});
			return written.version_id;
		} catch (error) {
			if (isStale(error)) return stale();
			// The series route can refuse a series for a component that a newer version no
			// longer holds, rather than answer the If-Match as stale.
			if (
				write?.route === "series" &&
				problemOf(error)?.type === "/problems/invalid-uploaded-series" &&
				(await movedOn())
			)
				return stale();
			await refuse(error, sources, sent, sentSeries, parts);
			return undefined;
		} finally {
			sending.current = false;
			onBusyChange(false);
		}
	};

	const send = async (
		write: Write,
		base: string,
	): Promise<{
		version_id: string;
		created: boolean;
		warnings: readonly WriteWarning[];
	}> => {
		const headers = { "If-Match": `"${base}"` };
		const { batch, series } = write;
		if (write.route === "series") {
			const written = await updateNetworkSeries(
				project,
				name,
				write.series,
				{ title: batch.title, description: batch.description },
				{ headers },
			);
			return { ...written, warnings: [] };
		}
		const written =
			series === undefined
				? await editComponentsWithJson(project, name, batch, { headers })
				: await editComponentsWithFormData(
						project,
						name,
						{ batch, series },
						{ headers },
					);
		return { ...written, created: true };
	};

	const goTo = (refusal: BatchRefusal) => {
		useSaveVersion.getState().goTo({
			project,
			name,
			type: refusal.entry.type,
			key: refusal.entry.name,
			field: refusal.field ?? "name",
		});
		void navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project, name, type: refusal.entry.type },
		});
	};

	const unchangedSinceRefusal =
		outcome?.kind === "refused" &&
		outcome.draft === draft &&
		outcome.series === series;
	const blank = title.trim() === "";
	const untitled = blank && record !== undefined && landed === undefined;
	const cannotSave =
		busy ||
		(landed === undefined &&
			(blank || unchangedSinceRefusal || record === undefined));
	const next = current.data?.version_number;

	const fields = (
		<>
			{outcome?.kind === "failed" && (
				<p
					role="alert"
					className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{outcome.messages.map((message) => (
						<span key={message} className="block">
							{message}
						</span>
					))}
				</p>
			)}
			<FloatingField
				id="version-title"
				label={t`Title`}
				help={undefined}
				invalid={untitled || titleProblem !== undefined}
				error={
					(untitled || titleProblem !== undefined) && (
						<FieldError id="version-title-error" className="text-xs">
							{titleProblem ?? t`A version needs a title.`}
						</FieldError>
					)
				}
			>
				<form.Field name="title">
					{(field) => (
						<Input
							id="version-title"
							className="h-11.5 rounded-lg px-3"
							value={title}
							disabled={busy || landed !== undefined}
							aria-invalid={untitled || titleProblem !== undefined}
							aria-describedby={
								untitled || titleProblem !== undefined
									? "version-title-error"
									: undefined
							}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setTitleProblem(undefined);
								field.handleChange(event.target.value);
							}}
						/>
					)}
				</form.Field>
			</FloatingField>
			<div className="flex min-h-11.5 items-center rounded-lg border border-border-strong px-3.5">
				<span className="font-semibold text-foreground">
					{plural(count, { one: "# change", other: "# changes" })}
				</span>
			</div>
			{outcome?.kind === "refused" && (
				<div className="flex flex-col gap-2">
					<p role="alert" className="text-destructive text-sm">
						{outcome.form?.map((message) => (
							<span key={message} className="block">
								{message}
							</span>
						)) ?? t`Nothing was saved. Your draft is kept.`}
					</p>
					<ScrollArea className="max-h-60 min-h-0 rounded-xl border">
						<ul aria-label={t`Refused changes`} className="divide-y">
							{outcome.refusals.map((refusal) => (
								<li
									key={`${refusal.entry.type}/${refusal.entry.name}/${refusal.field}/${refusal.message}`}
									className="flex items-center gap-3 px-3 py-2"
								>
									<span className="w-23 shrink-0 truncate text-muted-foreground text-xs">
										{typeSingularLabel(refusal.entry.type) ??
											typeLabel(refusal.entry.type)}
									</span>
									<span className="min-w-0 flex-1">
										<span className="block truncate text-foreground text-sm">
											{refusal.entry.name}
										</span>
										<span className="block text-destructive text-xs">
											{refusal.field === undefined
												? refusal.message
												: `${refusal.field}: ${refusal.message}`}
										</span>
									</span>
									<Button
										type="button"
										variant="link"
										size="sm"
										onClick={() => goTo(refusal)}
									>
										{t`Go to cell`}
									</Button>
								</li>
							))}
						</ul>
					</ScrollArea>
				</div>
			)}
			{describing ? (
				<div className="grid gap-1.5">
					<Label htmlFor="version-description">{t`Description`}</Label>
					<form.Field name="description">
						{(field) => (
							<Textarea
								id="version-description"
								autoFocus
								rows={3}
								value={field.state.value}
								disabled={busy || landed !== undefined}
								placeholder={t`What changed and why`}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						)}
					</form.Field>
				</div>
			) : (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="-mt-1 w-fit text-foreground-secondary"
					disabled={busy || landed !== undefined}
					onClick={() => setDescribing(true)}
				>
					<PlusIcon />
					{t`Add description`}
				</Button>
			)}
		</>
	);

	if (solve) {
		return (
			<SolveForm
				project={project}
				name={name}
				post={post.current}
				onDone={onDone}
				saveFirst={{
					heading: t`Save and solve`,
					fields,
					disabled: cannotSave,
					busy,
					save,
					onSubmittingChange: onSolvingChange,
					onSolved: () => {
						onDone();
						void navigate({
							to: "/projects/$project/networks/$name/solve",
							params: { project, name },
						});
					},
					onSaveOnly: () =>
						void save().then((version) => {
							if (version !== undefined) onDone();
						}),
				}}
			/>
		);
	}

	return (
		<form
			noValidate
			className="grid gap-5"
			onSubmit={(event) => {
				event.preventDefault();
				if (cannotSave) return;
				void save().then((version) => {
					if (version !== undefined) onDone();
				});
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`Save a new version`}</DialogTitle>
			</DialogHeader>
			{fields}
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={busy}
					onClick={onDone}
				>
					{t`Keep editing`}
				</Button>
				<Button type="submit" size="lg" disabled={cannotSave}>
					{next === undefined
						? t`Save version`
						: t`Save v${i18n.number(next + 1)}`}
				</Button>
			</DialogFooter>
		</form>
	);
}
