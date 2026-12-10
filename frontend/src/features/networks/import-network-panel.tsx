import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import {
	getGetImportQueryKey,
	getGetImportQueryOptions,
	useCancelImport,
	useImportNetwork,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetProjectQueryKey,
	getListProjectsQueryKey,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
	CANT_CHECK_AFTER,
	LOST_POLL_MS,
	MAX_IMPORT_BYTES,
} from "@/features/networks/constants";
import { ImportFailureNotice } from "@/features/networks/import-failure-notice";
import { ImportQueue } from "@/features/networks/import-queue";
import {
	NewNetworkFields,
	NewNetworkFieldsInfo,
	NewNetworkFieldsProblem,
} from "@/features/networks/new-network-fields";
import { trackRefusedUpload } from "@/features/networks/track-refused-upload";
import { useImportFailureAction } from "@/features/networks/use-import-failure-action";
import { useImportQueue } from "@/features/networks/use-import-queue";
import {
	rememberUpload,
	reportImportEnd,
	type TrayEntry,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useImportedSummary } from "@/features/networks/use-imported-summary";
import { useNewNetwork } from "@/features/networks/use-new-network";
import type { NewNetworkFieldsState } from "@/features/networks/use-new-network-fields";
import { useOpenImported } from "@/features/networks/use-open-imported";
import {
	countsOf,
	fileSizeWords,
	findImportFormat,
	isFinished,
	refusesOtherFiles,
	resetNetworkPath,
	seedCachedNetwork,
	stemOf,
} from "@/features/networks/utils";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { problemOf } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import {
	CheckIcon,
	FileIcon,
	FileUpIcon,
	Loader2Icon,
	XIcon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

declare module "@tanstack/react-router" {
	interface HistoryState {
		imported?: NetworkImport;
	}
}

const POLL_MS = 1_000;
// The dialog and the tray poll one query, so both ask alike: each failed poll counts at
// once (decision 8), and offline too, where a paused fetch would never fail.
const POLL_OPTIONS = { retry: false, networkMode: "always" } as const;

const isSettled = (imported: Pick<NetworkImport, "status"> | undefined) =>
	imported !== undefined && isFinished(imported.status);

function useImport(id: string) {
	return useQuery(
		getGetImportQueryOptions(id, {
			query: {
				...POLL_OPTIONS,
				refetchInterval: (query) =>
					isSettled(query.state.data) ? false : POLL_MS,
			},
		}),
	);
}

function landImported(queryClient: QueryClient, imported: NetworkImport) {
	// A network deleted under this name, here or elsewhere, may still be cached.
	resetNetworkPath(queryClient, imported);
	void queryClient.invalidateQueries({
		queryKey: getListAllNetworksQueryKey(),
	});
	void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
	void queryClient.invalidateQueries({
		queryKey: getListNetworksQueryKey(imported.project),
	});
	void queryClient.invalidateQueries({
		queryKey: getGetProjectQueryKey(imported.project),
	});
}

function useImportedTitle() {
	const { t } = useLingui();
	return (imported: NetworkImport) => {
		const name = imported.name;
		const count =
			imported.warnings.filter(
				(warning) => warning.type === "network-file-value-left-out",
			).length + imported.dropped_warnings;
		return count === 0
			? t`Imported ${name}`
			: t`Imported ${name}, ${plural(count, { one: "# value left out", other: "# values left out" })}`;
	};
}

export function ImportNetworkPanelTrackers() {
	const entries = useImportTray((state) => state.entries);
	const watching = useImportTray((state) => state.watching);
	return entries
		.filter((entry) => !isSettled(entry))
		.map((entry) => (
			<TrackedImport
				key={entry.id}
				entry={entry}
				watched={entry.id === watching}
			/>
		));
}

// Polls an import the tray lists, and shows how it ends unless the dialog shows it.
function TrackedImport({
	entry,
	watched,
}: {
	entry: TrayEntry;
	watched: boolean;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const summary = useImportedSummary();
	const title = useImportedTitle();
	const failureAction = useImportFailureAction();
	const openImported = useOpenImported();
	const lost = entry.failedPolls >= CANT_CHECK_AFTER;
	const poll = useQuery(
		getGetImportQueryOptions(entry.id, {
			query: {
				...POLL_OPTIONS,
				refetchInterval: (query) =>
					isSettled(query.state.data)
						? false
						: lost
							? LOST_POLL_MS
							: RUN_POLL_MS,
			},
		}),
	);
	const { id } = entry;
	const { data: imported, dataUpdatedAt, error, errorUpdateCount } = poll;
	const told = useRef(false);
	const countedErrors = useRef(errorUpdateCount);

	useEffect(() => {
		const failures = errorUpdateCount - countedErrors.current;
		if (failures <= 0) return;
		countedErrors.current = errorUpdateCount;
		const { forget, pollFailed } = useImportTray.getState();
		if (problemOf(error)?.type === "/problems/import-not-found") forget(id);
		else for (let i = 0; i < failures; i++) pollFailed(id);
	}, [id, error, errorUpdateCount]);

	// Every answered poll, even one that returns the same import, resets the count. An
	// unchanged answer is stored at most every RUN_POLL_MS, though the dialog asks every
	// second.
	useEffect(() => {
		if (dataUpdatedAt === 0 || !imported || isSettled(imported)) return;
		const { entries, update } = useImportTray.getState();
		const held = entries.find((entry) => entry.id === imported.id);
		const unchanged =
			held?.status === imported.status &&
			held.phase === (imported.phase ?? null) &&
			held.failedPolls === 0 &&
			dataUpdatedAt - Date.parse(held.seenAt) < RUN_POLL_MS;
		if (!unchanged) update(imported);
	}, [imported, dataUpdatedAt]);

	useEffect(() => {
		if (!imported || !isSettled(imported) || told.current) return;
		told.current = true;
		const { forget, update } = useImportTray.getState();
		reportImportEnd(imported);
		// The dialog shows how it ends, but a failure also stays listed and toasts its
		// next action. A taken name does neither: the dialog goes back to the form to
		// rename it.
		if (
			watched &&
			(imported.status !== "failed" ||
				imported.failure_reason === "network-exists")
		) {
			forget(imported.id);
			return;
		}
		update(imported);
		const name = imported.name;
		if (imported.status === "succeeded") {
			landImported(queryClient, imported);
			const shown = toast.add({
				title: title(imported),
				description: summary(countsOf(imported)),
				type: "success",
				actionProps: {
					children: t`Open`,
					onClick: () => {
						toast.close(shown);
						void openImported(imported, imported);
					},
				},
			});
		} else if (imported.status === "failed") {
			const names: Promise<string[]> =
				imported.failure_reason === "network-exists"
					? queryAgainIfCancelled(queryClient, {
							...getListNetworksQueryOptions(imported.project),
							staleTime: 0,
						}).then(
							(networks) => networks.items.map((network) => network.name),
							() => [],
						)
					: Promise.resolve([]);
			void names.then((names) => {
				const action = failureAction(
					{ ...entry, failure_reason: imported.failure_reason ?? null },
					names,
				);
				const shown = toast.add({
					// Every problem and every warning sit in the Activity tray.
					title: t`Couldn't import ${name}`,
					type: "error",
					actionProps: {
						children: action.label,
						onClick: () => {
							toast.close(shown);
							action.onClick();
						},
					},
				});
			});
		}
	}, [
		imported,
		watched,
		entry,
		queryClient,
		summary,
		title,
		failureAction,
		openImported,
		t,
	]);

	return null;
}

export function ImportNetworkPanel({
	fields,
	active,
	autoFocus,
	onBusyChange,
	onRunningChange,
	onProgressChange,
	onBackground,
	onDone,
}: {
	fields: NewNetworkFieldsState;
	active: boolean;
	autoFocus: boolean;
	onBusyChange: (busy: boolean) => void;
	onRunningChange: (id: string | undefined) => void;
	onProgressChange: (shown: boolean) => void;
	onBackground: (id: string) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const refreshLists = useRefreshLists();
	const importNetwork = useImportNetwork();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { destination } = fields;
	const [retry, setRetry] = useState(() => useNewNetwork.getState().retry);
	const fileInput = useRef<HTMLInputElement>(null);
	const [problem, setProblem] = useState<string>();
	const [importId, setImportIdState] = useState<string>();
	const setImportId = (id: string | undefined) => {
		setImportIdState(id);
		onProgressChange(id !== undefined);
	};
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	useEffect(() => {
		if (active) return;
		setProblem(undefined);
	}, [active]);

	const form = useForm({
		defaultValues: { file: retry?.file ?? null },
		onSubmit: async ({ value }) => {
			if (!value.file) return;
			setProblem(undefined);
			fields.setTaken(undefined);
			onBusyChange(true);
			const shared = fields.form.state.values;
			const name = shared.name.trim();
			const description = shared.description.trim();
			let project: string | undefined;
			try {
				project = await destination.ensureProject(setProblem);
				if (project === undefined) return;
				const framework = destination.values.framework;
				const format = findImportFormat(
					capabilities.data,
					framework,
					value.file.name,
				)?.format;
				if (format === undefined) {
					setProblem(t`This server does not import ${framework} files.`);
					return;
				}
				const accepted = await importNetwork
					.mutateAsync({
						project,
						data: { file: value.file },
						params: {
							name,
							format,
							...(description !== "" && { description }),
						},
					})
					.catch((error: unknown) => {
						trackRefusedUpload(framework.toLowerCase(), error);
						throw error;
					});
				queryClient.setQueryData(getGetImportQueryKey(accepted.id), accepted);
				rememberUpload(accepted.id, {
					file: value.file,
					format,
					framework: framework.toLowerCase(),
				});
				const tray = useImportTray.getState();
				tray.track(accepted);
				if (retry) {
					tray.forget(retry.replaces);
					setRetry(undefined);
				}
				// The dialog left with its page before the 202, so only the tray can watch
				// the import.
				if (!mounted.current) {
					useNewNetwork.getState().close();
					return;
				}
				tray.watch(accepted.id);
				setImportId(accepted.id);
				onRunningChange(accepted.id);
			} catch (error) {
				const taken = error instanceof ApiError && error.status === 409;
				if (taken) void refreshLists();
				if (!taken || !fields.refuseName({ project: project ?? "", name }))
					setProblem(
						problemOf(error)?.detail ??
							t`The server did not take the file. Try again.`,
					);
			} finally {
				onBusyChange(false);
			}
		},
	});
	const file = useStore(form.store, (state) => state.values.file);
	const isSubmitting = useStore(form.store, (state) => state.isSubmitting);
	const name = useStore(fields.form.store, (state) => state.values.name);

	const stem = file ? stemOf(file) : "";
	const suggestion = retry
		? retry.name
		: !destination.networksSettled || stem === ""
			? undefined
			: fields.freeName(stem);

	const retryFileName = retry?.fileName;

	const dropped = useNewNetwork((state) => state.files);
	const takeDropped = useEffectEvent((chosen: File[]) => {
		useNewNetwork.getState().takeFiles();
		// A drop after a failed or cancelled import starts again with its files.
		if (importId !== undefined) {
			form.reset();
			setImportId(undefined);
		}
		takeFiles(chosen);
	});
	useEffect(() => {
		if (dropped !== undefined) takeDropped(dropped);
	}, [dropped]);

	// The queue holds two files or more, or any it could not send; one left goes back
	// to the form.
	const held = useImportQueue((state) => state.rows);
	const discarding = useImportQueue((state) => state.discarding);
	const rows = discarding ? [] : held;
	const [lone] = rows;
	const loneFile =
		rows.length === 1 && lone?.status === "waiting" ? lone.file : undefined;
	const takeLone = useEffectEvent((chosen: File) => {
		useImportQueue.getState().clear();
		take(chosen);
	});
	useEffect(() => {
		if (loneFile !== undefined) takeLone(loneFile);
	}, [loneFile]);

	const take = (chosen: File) => {
		setProblem(undefined);
		form.setFieldValue("file", chosen);
		// A name in error gives way to the new file's.
		if (fields.nameError !== undefined) fields.form.resetField("name");
	};

	// A list takes more files; otherwise the files chosen replace the form's.
	const takeFiles = (chosen: File[]) => {
		const [first] = chosen;
		if (first === undefined) return;
		if (useImportQueue.getState().sending) {
			toast.add({
				title: t`A network is already being created.`,
				type: "error",
			});
			return;
		}
		if (rows.length === 0 && chosen.length === 1) {
			take(first);
			return;
		}
		if (refusesOtherFiles(chosen)) return;
		setProblem(undefined);
		form.setFieldValue("file", null);
		useImportQueue.getState().add(chosen);
	};

	const refusal = !file
		? undefined
		: !file.name.toLowerCase().endsWith(".nc")
			? t`${file.name} is not a .nc file.`
			: file.size > MAX_IMPORT_BYTES
				? t`The file is larger than 4 GiB, the most the server takes.`
				: undefined;
	const fileFormat = file
		? findImportFormat(
				capabilities.data,
				destination.values.framework,
				file.name,
			)?.title
		: undefined;
	const shownProblem = problem ?? destination.loadProblem;
	const ready = file !== null && refusal === undefined && fields.ready;

	const chooser = (
		<input
			ref={fileInput}
			type="file"
			accept=".nc"
			multiple={!file}
			hidden
			onChange={(event) => {
				const chosen = Array.from(event.target.files ?? []);
				if (file) {
					const [replacement] = chosen;
					if (replacement) take(replacement);
				} else takeFiles(chosen);
				event.target.value = "";
			}}
		/>
	);

	if (importId !== undefined)
		return (
			<ImportProgress
				id={importId}
				name={name.trim()}
				onBackground={() => onBackground(importId)}
				onSucceeded={(imported) => {
					landImported(queryClient, imported);
					if (imported.network)
						seedCachedNetwork(queryClient, imported.network);
					onDone();
					void navigate({
						to: "/projects/$project/networks/$name",
						params: { project: imported.project, name: imported.name },
						state: (previous) => ({ ...previous, imported }),
					});
				}}
				onNameTaken={(imported) => {
					void queryClient.invalidateQueries({
						queryKey: getListNetworksQueryKey(imported.project),
					});
					// The network that holds the name is on the project page too, which
					// reads the listing rather than the project's own route.
					void queryClient.invalidateQueries({
						queryKey: getListAllNetworksQueryKey(),
					});
					if (
						!fields.refuseName({
							project: imported.project,
							name: imported.name,
						})
					)
						setProblem(
							imported.error ??
								t`A network of that name is already in this project.`,
						);
					setImportId(undefined);
					onRunningChange(undefined);
				}}
				onEnded={() => onRunningChange(undefined)}
				onChooseAnother={() => {
					form.reset({ file: null }, { keepDefaultValues: true });
					if (
						fields.nameError !== undefined ||
						!fields.form.getFieldMeta("name")?.isDirty
					)
						fields.form.resetField("name");
					setImportId(undefined);
				}}
				onClose={onDone}
			/>
		);

	if (rows.length > 0 && loneFile === undefined)
		return (
			<ImportQueue
				fields={fields}
				onBusyChange={onBusyChange}
				onFiles={takeFiles}
				onDone={onDone}
			/>
		);

	const size = file ? fileSizeWords(file.size) : "";

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (ready && !isSubmitting) void form.handleSubmit();
			}}
			className="grid grid-cols-1 gap-4"
		>
			{file ? (
				<div className="rounded-lg border bg-background px-3.5 py-3">
					<div className="flex items-center gap-3">
						<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
							<FileIcon className="size-4.5" />
						</span>
						<span className="min-w-0 flex-1">
							<span className="block truncate font-semibold">{file.name}</span>
							<span className="block text-foreground-secondary">
								{fileFormat ? `${size} · ${fileFormat}` : size}
							</span>
						</span>
						<Button
							type="button"
							variant="outline"
							size="default"
							autoFocus={autoFocus}
							onClick={() => fileInput.current?.click()}
						>
							{t`Replace`}
						</Button>
					</div>
					{refusal !== undefined && (
						<p role="alert" className="mt-1 text-xs text-destructive">
							{refusal}
						</p>
					)}
					{chooser}
				</div>
			) : (
				<div>
					<Button
						type="button"
						variant="ghost"
						autoFocus={autoFocus}
						onClick={() => fileInput.current?.click()}
						className="h-37 w-full flex-col gap-2 rounded-xl border-2 border-border-strong border-dashed bg-background text-sm font-normal whitespace-normal"
					>
						<span className="flex size-10 items-center justify-center rounded-full border bg-card text-primary">
							<FileUpIcon className="size-4.5" strokeWidth={1.5} />
						</span>
						<span className="flex flex-col gap-0.5">
							<span className="font-semibold">
								{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
								{retryFileName ? (
									<Trans>
										Drop {retryFileName} here again, or{" "}
										<span className="text-primary underline underline-offset-3">
											browse
										</span>
									</Trans>
								) : (
									<Trans>
										Drop a network file here, or{" "}
										<span className="text-primary underline underline-offset-3">
											browse
										</span>
									</Trans>
								)}
								{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
							</span>
							<span className="text-foreground-secondary">{t`PyPSA netCDF (.nc)`}</span>
						</span>
					</Button>
					{chooser}
				</div>
			)}
			{shownProblem !== undefined && (
				<NewNetworkFieldsProblem>{shownProblem}</NewNetworkFieldsProblem>
			)}
			<NewNetworkFields
				fields={fields}
				active={active}
				suggestion={suggestion}
			/>
			<NewNetworkFieldsInfo>
				{t`Framework, snapshots and time axis come from the file.`}
			</NewNetworkFieldsInfo>
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={isSubmitting}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg" disabled={!ready || isSubmitting}>
					{t`Import network`}
				</Button>
			</DialogFooter>
		</form>
	);
}

function ImportProgress({
	id,
	name,
	onBackground,
	onSucceeded,
	onNameTaken,
	onEnded,
	onChooseAnother,
	onClose,
}: {
	id: string;
	name: string;
	onBackground: () => void;
	onSucceeded: (imported: NetworkImport) => void;
	onNameTaken: (imported: NetworkImport) => void;
	onEnded: () => void;
	onChooseAnother: () => void;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const summary = useImportedSummary();
	const title = useImportedTitle();
	const poll = useImport(id);
	const imported = poll.data;
	const cancel = useCancelImport();
	const [problem, setProblem] = useState<string>();
	const lastPhase = useRef<"reading" | "saving">(undefined);
	if (imported?.status === "running")
		lastPhase.current = imported.phase === "saving" ? "saving" : "reading";

	const status = imported?.status;
	const ended = status === "failed" || status === "cancelled";
	const isOpen = useNewNetwork((state) => state.isOpen);
	const handled = useRef(false);
	useEffect(() => {
		// Once the dialog closes on a running import, the tray owns it.
		if (!isOpen) handled.current = true;
		if (!imported || !isSettled(imported) || handled.current) return;
		// Once the dialog lets the import go, even while it animates closed, the tray
		// reports how it ends.
		if (useImportTray.getState().watching !== id) return;
		handled.current = true;
		if (imported.status === "succeeded") {
			onSucceeded(imported);
			toast.add({
				title: title(imported),
				description: summary(countsOf(imported)),
				type: "success",
			});
		} else if (imported.failure_reason === "network-exists")
			onNameTaken(imported);
		else onEnded();
	}, [id, isOpen, imported, onSucceeded, onNameTaken, onEnded, summary, title]);

	const steps = [t`Waiting`, t`Reading the file`, t`Saving components`];
	const stopped = !imported?.started_at
		? 0
		: imported.failure_reason === "network-file-unreadable"
			? 1
			: lastPhase.current === "saving"
				? 2
				: 1;
	const at = ended
		? stopped
		: status === "succeeded"
			? 3
			: status === "running"
				? imported?.phase === "saving"
					? 2
					: 1
				: 0;

	const cancelImport = async () => {
		setProblem(undefined);
		try {
			const cancelled = await cancel.mutateAsync({ id });
			queryClient.setQueryData(getGetImportQueryKey(id), cancelled);
		} catch (error) {
			const refusal = problemOf(error);
			if (refusal?.type === "/problems/import-finished")
				void queryClient.invalidateQueries({
					queryKey: getGetImportQueryKey(id),
				});
			setProblem(refusal?.detail ?? t`Could not cancel the import. Try again.`);
		}
	};

	// One failed check is not lost: the dialog warns when the tray does.
	const failedPolls = useImportTray(
		(state) => state.entries.find((entry) => entry.id === id)?.failedPolls ?? 0,
	);
	const lost =
		poll.error && !ended && failedPolls >= CANT_CHECK_AFTER
			? (problemOf(poll.error)?.detail ??
				t`Could not check on the import. It may still be running.`)
			: undefined;
	const detail = status === "failed" ? undefined : (problem ?? lost);
	const failureClass =
		"mt-3 rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive";

	return (
		<div className="grid grid-cols-1 gap-4">
			<DialogHeader>
				<DialogTitle>
					{status === "failed"
						? t`Could not import ${name}`
						: status === "cancelled"
							? t`Import cancelled`
							: t`Importing ${name}`}
				</DialogTitle>
			</DialogHeader>
			<div>
				<ul>
					{steps.map((label, i) => (
						<li
							key={label}
							aria-current={i === at ? "step" : undefined}
							className="flex h-9 items-center justify-between border-b last:border-b-0"
						>
							<span
								className={cn(
									i <= at ? "text-foreground" : "text-muted-foreground",
								)}
							>
								{label}
							</span>
							<StepState
								state={
									i < at || (i === at && status === "succeeded")
										? "complete"
										: i === at
											? ended
												? "stopped"
												: "active"
											: ended
												? "not-started"
												: "queued"
								}
							/>
						</li>
					))}
				</ul>
				{status === "failed" && imported !== undefined && (
					<div role="alert" className={failureClass}>
						<ImportFailureNotice imported={imported} />
					</div>
				)}
				{detail !== undefined && (
					<p role="alert" className={failureClass}>
						{detail}
					</p>
				)}
				{!ended && (
					<p className="mt-3 text-xs text-muted-foreground">
						{t`You can close this. The import carries on and you will be told when it is done.`}
					</p>
				)}
			</div>
			<DialogFooter>
				{ended ? (
					<>
						<Button type="button" variant="ghost" size="lg" onClick={onClose}>
							{t`Close`}
						</Button>
						<Button type="button" size="lg" onClick={onChooseAnother}>
							{t`Choose another file`}
						</Button>
					</>
				) : (
					<>
						<Button
							type="button"
							variant="outline"
							size="lg"
							disabled={cancel.isPending || status === "succeeded"}
							onClick={() => void cancelImport()}
						>
							{t`Cancel import`}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="lg"
							onClick={onBackground}
						>
							{t`Continue in background`}
						</Button>
					</>
				)}
			</DialogFooter>
		</div>
	);
}

function StepState({
	state,
}: {
	state: "complete" | "active" | "stopped" | "queued" | "not-started";
}) {
	const { t } = useLingui();
	switch (state) {
		case "complete":
			return (
				<CheckIcon
					aria-label={t`Complete`}
					strokeWidth={2}
					className="size-3.5 text-success"
				/>
			);
		case "active":
			return (
				<Loader2Icon
					aria-label={t`In progress`}
					className="size-3.5 animate-spin text-foreground-secondary"
				/>
			);
		case "stopped":
			return (
				<XIcon
					aria-label={t`Stopped`}
					strokeWidth={2}
					className="size-3.5 text-destructive"
				/>
			);
		case "queued":
			return <span className="text-xs text-muted-foreground">{t`Queued`}</span>;
		case "not-started":
			return (
				<span className="text-xs text-muted-foreground">{t`Not started`}</span>
			);
	}
}
