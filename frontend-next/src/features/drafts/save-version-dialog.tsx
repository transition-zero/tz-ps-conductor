import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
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
import { useEffect, useMemo, useRef, useState } from "react";
import { type Draft, emptyDraft, toBatch } from "@/features/drafts/draft";
import {
	afterBatch,
	componentPart,
	restsOn,
	seriesPart,
} from "@/features/drafts/record";
import { clearSaved, draftKey, followVersion } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import {
	type BatchRefusal,
	changeCount,
	draftPatch,
	mapBatchProblem,
	suggestTitle,
} from "@/features/drafts/utils";
import { refusalOf, typeLabel } from "@/features/networks/utils";
import { FloatingField } from "@/features/runs/floating-field";
import { type Post, SolveForm } from "@/features/runs/solve-form";
import { problemOf } from "@/lib/errors";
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

type Outcome =
	| { kind: "refused"; draft: Draft; refusals: BatchRefusal[]; form?: string }
	| { kind: "failed"; message: string };

export function SaveVersionDialog() {
	const network = useSaveVersion((state) => state.network);
	const close = useSaveVersion((state) => state.close);
	const [busy, setBusy] = useState(false);
	return (
		<Dialog
			open={network !== null}
			onOpenChange={(next) => {
				if (!next && !busy) close();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!busy}>
				{network && (
					<SaveVersionDialogBody
						key={`${network.project}/${network.name}/${network.solve}`}
						project={network.project}
						name={network.name}
						solve={network.solve}
						busy={busy}
						onBusyChange={setBusy}
						onDone={close}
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
	onDone,
}: {
	project: string;
	name: string;
	solve: boolean;
	busy: boolean;
	onBusyChange: (busy: boolean) => void;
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
	const { names, tokens } = useMemo(() => {
		const items = types.data?.items ?? [];
		return {
			names: new Map(
				items.map((each) => [each.url_token, each.component_type]),
			),
			tokens: new Map(
				items.map((each) => [each.component_type, each.url_token]),
			),
		};
	}, [types.data]);
	const draft = componentPart(record);
	const series = seriesPart(record);
	const [typed, setTitle] = useState<string>();
	const title = typed ?? suggestTitle(draft, series, names);
	const [description, setDescription] = useState("");
	const [describing, setDescribing] = useState(false);
	const [titleProblem, setTitleProblem] = useState<string>();
	const [outcome, setOutcome] = useState<Outcome>();
	const post = useRef<Post>({ key: crypto.randomUUID() });
	const sending = useRef(false);
	// Set once the save landed, so a solve that failed after it solves that version
	// when tried again rather than saving a second time.
	const saved = useRef<string>(undefined);
	const count = changeCount(record);
	// Rests on another version than the current one; the 412 path covers what this
	// tab has not seen yet.
	const stale =
		record !== undefined &&
		currentId !== "" &&
		saved.current === undefined &&
		!restsOn(record, currentId);

	useEffect(() => {
		if (record === undefined && saved.current === undefined) onDone();
	}, [record, onDone]);

	const refuse = (
		error: unknown,
		sources: Parameters<typeof mapBatchProblem>[1],
		sent: Draft,
	) => {
		const problem = problemOf(error);
		if (problem === null || problem === undefined) {
			setOutcome({
				kind: "failed",
				message: t`Could not save the version. Try again.`,
			});
			return;
		}
		const mapped = mapBatchProblem(problem, sources, sent, tokens);
		setTitleProblem(mapped.title);
		if (mapped.refusals.length === 0) {
			setOutcome(
				mapped.title !== undefined && mapped.form === undefined
					? undefined
					: { kind: "failed", message: mapped.form ?? problem.detail ?? "" },
			);
			return;
		}
		useSaveVersion.getState().refuse(draftKey(project, name), mapped.refusals);
		setOutcome({
			kind: "refused",
			draft: sent,
			refusals: mapped.refusals,
			form: mapped.form,
		});
	};

	// The network is read again, so the header shows the draft stale.
	const refusedStale = async () => {
		await invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
		onDone();
		useReapplyDraft.getState().open({ project, name });
	};

	const save = async (): Promise<string | undefined> => {
		if (saved.current !== undefined) return saved.current;
		if (record === undefined || sending.current) return undefined;
		if (stale) return undefined;
		sending.current = true;
		onBusyChange(true);
		useSaveVersion.getState().setSaving(draftKey(project, name));
		const sent = draft ?? emptyDraft(record.baseVersion);
		const { batch, sources } = toBatch(sent, title.trim(), description);
		try {
			let patch: SeriesPatch | undefined;
			if (series !== undefined) {
				const built = await draftPatch(
					queryClient,
					{ project, name, framework },
					series,
					draft,
				);
				if ("stale" in built) {
					await refusedStale();
					return undefined;
				}
				if ("problems" in built) {
					setOutcome({ kind: "failed", message: built.problems.join(" ") });
					return undefined;
				}
				patch =
					Object.keys(built.patch).length === 0
						? undefined
						: draft === undefined
							? built.patch
							: afterBatch(built.patch, draft);
			}
			const written = await send(batch, patch, record.baseVersion);
			saved.current = written.version_id;
			await Promise.all([
				invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]),
				queryClient.invalidateQueries({
					queryKey: getListNetworksQueryKey(project),
				}),
			]);
			if (written.version_id !== record.baseVersion) {
				await followVersion(project, name, record.baseVersion, {
					version_id: written.version_id,
					parent_version_id: record.baseVersion,
				});
			}
			await clearSaved(project, name, record);
			useSaveVersion.getState().refuse(draftKey(project, name), []);
			const number = current.data?.version_number;
			if (!written.created) {
				toast.add({ title: t`Nothing changed.`, type: "success" });
				return written.version_id;
			}
			toast.add({
				title:
					number === undefined
						? t`Saved a new version`
						: t`Saved v${i18n.number(number + 1)}`,
				description:
					written.warnings.length === 0
						? batch.title
						: written.warnings
								.map((warning) => `${warning.location}: ${warning.message}`)
								.join(" "),
				type: written.warnings.length === 0 ? "success" : "warning",
			});
			return written.version_id;
		} catch (error) {
			if (refusalOf(error, "").stale) {
				await refusedStale();
				return undefined;
			}
			refuse(error, sources, sent);
			return undefined;
		} finally {
			sending.current = false;
			useSaveVersion.getState().setSaving(null);
			onBusyChange(false);
		}
	};

	// A batch holds at least one operation, so a draft of series alone is written by
	// the series route.
	const send = async (
		batch: ComponentBatch,
		patch: SeriesPatch | undefined,
		base: string,
	): Promise<{
		version_id: string;
		created: boolean;
		warnings: readonly WriteWarning[];
	}> => {
		const headers = { "If-Match": `"${base}"` };
		if (batch.operations.length === 0) {
			const written = await updateNetworkSeries(
				project,
				name,
				patch ?? {},
				{ title: batch.title, description: batch.description },
				{ headers },
			);
			return { ...written, warnings: [] };
		}
		const written =
			patch === undefined
				? await editComponentsWithJson(project, name, batch, { headers })
				: await editComponentsWithFormData(
						project,
						name,
						{ batch, series: patch },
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
		outcome?.kind === "refused" && outcome.draft === draft;
	const blank = title.trim() === "";
	const cannotSave =
		busy ||
		stale ||
		blank ||
		unchangedSinceRefusal ||
		(record === undefined && saved.current === undefined);
	const next = current.data?.version_number;

	const fields = (
		<>
			{outcome?.kind === "failed" && (
				<p
					role="alert"
					className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{outcome.message}
				</p>
			)}
			<FloatingField
				id="version-title"
				label={t`Title`}
				help={undefined}
				invalid={blank || titleProblem !== undefined}
				error={
					(blank || titleProblem !== undefined) && (
						<FieldError id="version-title-error" className="text-xs">
							{titleProblem ?? t`A version needs a title.`}
						</FieldError>
					)
				}
			>
				<Input
					id="version-title"
					className="h-11.5 rounded-lg px-3"
					value={title}
					disabled={busy}
					aria-invalid={blank || titleProblem !== undefined}
					aria-describedby={
						blank || titleProblem !== undefined
							? "version-title-error"
							: undefined
					}
					onChange={(event) => {
						setTitleProblem(undefined);
						setTitle(event.target.value);
					}}
				/>
			</FloatingField>
			<div className="flex min-h-11.5 items-center rounded-lg border border-border-strong px-3.5">
				<span className="font-semibold text-foreground">
					{plural(count, { one: "# change", other: "# changes" })}
				</span>
			</div>
			{outcome?.kind === "refused" && (
				<div className="flex flex-col gap-2">
					<p role="alert" className="text-destructive text-sm">
						{outcome.form ?? t`Nothing was saved. Your draft is kept.`}
					</p>
					<ScrollArea className="max-h-60 min-h-0 rounded-xl border">
						<ul aria-label={t`Refused changes`} className="divide-y">
							{outcome.refusals.map((refusal) => (
								<li
									key={`${refusal.entry.type}/${refusal.entry.name}/${refusal.field}/${refusal.message}`}
									className="flex items-center gap-3 px-3 py-2"
								>
									<span className="w-23 shrink-0 truncate text-muted-foreground text-xs">
										{typeLabel(refusal.entry.type)}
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
					<Textarea
						id="version-description"
						autoFocus
						rows={3}
						value={description}
						disabled={busy}
						placeholder={t`What changed and why`}
						onChange={(event) => setDescription(event.target.value)}
					/>
				</div>
			) : (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="-mt-1 w-fit text-foreground-secondary"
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
					save,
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
