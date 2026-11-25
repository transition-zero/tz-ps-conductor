import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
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
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model/capabilities";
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
import { useEffect, useRef, useState } from "react";
import { nameInUse, nameRefusal, nextNewName } from "@/features/forms/names";
import {
	CANT_CHECK_AFTER,
	MAX_IMPORT_BYTES,
} from "@/features/networks/constants";
import { NetworkDestinationFields } from "@/features/networks/network-destination-fields";
import { useImportFailureAction } from "@/features/networks/use-import-failure-action";
import {
	rememberUpload,
	type TrayEntry,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useImportedSummary } from "@/features/networks/use-imported-summary";
import { useNetworkDestination } from "@/features/networks/use-network-destination";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { useOpenImported } from "@/features/networks/use-open-imported";
import { countsOf, isFinished } from "@/features/networks/utils";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldError } from "@/ui/field";
import { CheckIcon, FileUpIcon, Loader2Icon, XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { toast } from "@/ui/toast";

declare module "@tanstack/react-router" {
	interface HistoryState {
		imported?: NetworkImport;
	}
}

const POLL_MS = 1_000;
// How often the tray asks after an import it cannot reach.
const LOST_POLL_MS = 30_000;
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

export function ImportNetworkDialog() {
	const { t } = useLingui();
	const open = useNewNetwork((state) => state.dialog === "import");
	const project = useNewNetwork((state) => state.project);
	const close = useNewNetwork((state) => state.close);
	const file = useNewNetwork((state) => state.file);
	const watch = useImportTray((state) => state.watch);
	const setTrayOpen = useImportTray((state) => state.setOpen);
	const [uploading, setUploading] = useState(false);
	const [running, setRunning] = useState<string>();

	const toBackground = (id: string) => {
		const name =
			useImportTray.getState().entries.find((entry) => entry.id === id)?.name ??
			"";
		const shown = toast.add({
			title: t`Importing ${name}`,
			actionProps: {
				children: t`Show`,
				onClick: () => {
					toast.close(shown);
					setTrayOpen(true);
				},
			},
		});
		setRunning(undefined);
		watch(undefined);
		close();
	};
	const done = () => {
		setRunning(undefined);
		watch(undefined);
		close();
	};

	return (
		<>
			<Dialog
				open={open}
				onOpenChange={(next) => {
					if (next || uploading) return;
					if (running) toBackground(running);
					else done();
				}}
			>
				<DialogContent className="sm:max-w-130" showCloseButton={!uploading}>
					<ImportNetworkForm
						initialProject={project}
						initialFile={file}
						onUploadingChange={setUploading}
						onRunningChange={setRunning}
						onBackground={toBackground}
						onDone={done}
					/>
				</DialogContent>
			</Dialog>
			<ImportTrackers />
		</>
	);
}

function ImportTrackers() {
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

// Polls an import the tray lists, and reports how it ends unless the dialog shows it.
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
		if (isApiNotFound(error)) forget(id);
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
		// The dialog reports what it shows; a failure it shows stays listed, except a
		// taken name, which the dialog takes back to the form to rename.
		if (watched) {
			if (
				imported.status === "failed" &&
				imported.failure_reason !== "network-exists"
			)
				update(imported);
			else forget(imported.id);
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
					? queryClient
							.fetchQuery({
								...getListNetworksQueryOptions(imported.project),
								staleTime: 0,
							})
							.then(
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
					title: t`Couldn't import ${name}`,
					description: imported.error ?? undefined,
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

// The import names a format, and only the server knows which ones it reads.
function findImportFormat(
	capabilities: Capabilities | undefined,
	framework: string,
	fileName: string,
): string | undefined {
	return capabilities?.network_files.formats?.find(
		(format) =>
			format.can_import &&
			format.framework.toLowerCase() === framework.toLowerCase() &&
			fileName.toLowerCase().endsWith(format.file_extension.toLowerCase()),
	)?.format;
}

function ImportNetworkForm({
	initialProject,
	initialFile,
	onUploadingChange,
	onRunningChange,
	onBackground,
	onDone,
}: {
	initialProject?: string;
	initialFile?: File;
	onUploadingChange: (uploading: boolean) => void;
	onRunningChange: (id: string | undefined) => void;
	onBackground: (id: string) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const importNetwork = useImportNetwork();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const destination = useNetworkDestination(initialProject);
	const fileInput = useRef<HTMLInputElement>(null);
	const [tooMany, setTooMany] = useState(false);
	const [hover, setHover] = useState(false);
	const [takenName, setTakenName] = useState<{
		project: string;
		name: string;
	}>();
	const [problem, setProblem] = useState<string>();
	const [importId, setImportId] = useState<string>();

	const form = useForm({
		defaultValues: { file: initialFile ?? null, name: "" },
		onSubmit: async ({ value }) => {
			if (!value.file) return;
			setProblem(undefined);
			setTakenName(undefined);
			onUploadingChange(true);
			const name = value.name.trim();
			let project: string | undefined;
			try {
				project = await destination.ensureProject(setProblem);
				if (project === undefined) return;
				const framework = destination.values.framework;
				const format = findImportFormat(
					capabilities.data,
					framework,
					value.file.name,
				);
				if (format === undefined) {
					setProblem(t`This server does not import ${framework} files.`);
					return;
				}
				const accepted = await importNetwork.mutateAsync({
					project,
					data: { file: value.file },
					params: { name, format },
				});
				queryClient.setQueryData(getGetImportQueryKey(accepted.id), accepted);
				rememberUpload(accepted.id, { file: value.file, format });
				const tray = useImportTray.getState();
				tray.track(accepted);
				tray.watch(accepted.id);
				setImportId(accepted.id);
				onRunningChange(accepted.id);
			} catch (error) {
				if (error instanceof ApiError && error.status === 409)
					setTakenName({ project: project ?? "", name });
				else
					setProblem(
						problemOf(error)?.detail ??
							t`The server did not take the file. Try again.`,
					);
			} finally {
				onUploadingChange(false);
			}
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const isSubmitting = useStore(form.store, (state) => state.isSubmitting);

	const { networkNames, networksSettled } = destination;
	const suggestName = (file: File | null) => {
		const stem = file?.name.replace(/\.[^.]*$/, "") ?? "";
		return stem === "" || nameInUse(stem, networkNames) === undefined
			? stem
			: nextNewName(stem, networkNames);
	};

	const take = (files: File[]) => {
		if (files.length > 1) {
			setTooMany(true);
			return;
		}
		const file = files[0];
		if (!file) return;
		setTooMany(false);
		setProblem(undefined);
		form.setFieldValue("file", file);
		form.resetField("name");
		if (networksSettled)
			form.setFieldValue("name", suggestName(file), { dontUpdateMeta: true });
	};

	const nameSuggestion = suggestName(values.file);
	useEffect(() => {
		if (networksSettled && !form.getFieldMeta("name")?.isDirty)
			form.setFieldValue("name", nameSuggestion, { dontUpdateMeta: true });
	}, [form, networksSettled, nameSuggestion]);

	const nameTaken = t`A network of that name is already in this project.`;
	const nameError =
		nameRefusal(values.name, networkNames, nameTaken) ??
		(takenName?.project === destination.values.project &&
		takenName.name === values.name.trim()
			? nameTaken
			: undefined);
	const refusal = !values.file
		? undefined
		: !values.file.name.toLowerCase().endsWith(".nc")
			? t`${values.file.name} is not a .nc file.`
			: values.file.size > MAX_IMPORT_BYTES
				? t`The file is larger than 1 GiB, the most the server takes.`
				: undefined;
	const shownProblem = problem ?? destination.loadProblem;
	const ready =
		values.file !== null &&
		refusal === undefined &&
		destination.ready &&
		values.name.trim() !== "" &&
		nameError === undefined;
	const submit = () => {
		if (ready && !isSubmitting) void form.handleSubmit();
	};

	const chooser = (
		<input
			ref={fileInput}
			type="file"
			accept=".nc"
			hidden
			onChange={(event) => {
				take([...(event.target.files ?? [])]);
				event.target.value = "";
			}}
		/>
	);

	if (importId !== undefined)
		return (
			<ImportProgress
				id={importId}
				name={values.name.trim()}
				onBackground={() => onBackground(importId)}
				onSucceeded={(imported) => {
					landImported(queryClient, imported);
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
					setTakenName({ project: imported.project, name: imported.name });
					form.setFieldValue("name", imported.name);
					setImportId(undefined);
					onRunningChange(undefined);
				}}
				onEnded={() => onRunningChange(undefined)}
				onChooseAnother={() => {
					form.reset({ file: null, name: "" }, { keepDefaultValues: true });
					setImportId(undefined);
				}}
				onClose={onDone}
			/>
		);

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`Import a network`}</DialogTitle>
			</DialogHeader>
			{values.file ? (
				<>
					<div className="rounded-lg border bg-background px-3.5 py-2.5">
						<div className="flex items-center justify-between gap-3">
							<span className="min-w-0">
								<span className="block truncate font-medium">
									{values.file.name}
								</span>
								<span className="block text-xs text-muted-foreground">
									{values.file.size > 1e6
										? t`${i18n.number(values.file.size / 1e6, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} MB`
										: t`${i18n.number(Math.max(1, Math.round(values.file.size / 1e3)))} kB`}
								</span>
							</span>
							<button
								type="button"
								className="text-foreground-secondary underline-offset-2 hover:text-foreground hover:underline"
								onClick={() => fileInput.current?.click()}
							>
								{t`Change`}
							</button>
						</div>
						{refusal !== undefined && (
							<p role="alert" className="mt-1 text-xs text-destructive">
								{refusal}
							</p>
						)}
						{chooser}
					</div>
					{shownProblem !== undefined && (
						<p
							role="alert"
							className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
						>
							{shownProblem}
						</p>
					)}
					<form.Field name="name">
						{(field) => (
							<div className="grid gap-1.5">
								<Label htmlFor="import-network-name">{t`Name`}</Label>
								<Input
									id="import-network-name"
									required
									value={field.state.value}
									aria-invalid={nameError !== undefined}
									aria-describedby={
										nameError ? "import-network-name-error" : undefined
									}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
								{nameError !== undefined && (
									<FieldError
										id="import-network-name-error"
										className="text-xs"
									>
										{nameError}
									</FieldError>
								)}
							</div>
						)}
					</form.Field>
					<NetworkDestinationFields destination={destination} />
				</>
			) : (
				<div>
					<fieldset
						aria-label={t`Drop a .nc file here`}
						onDragOver={(event) => {
							event.preventDefault();
							setHover(true);
						}}
						onDragLeave={() => setHover(false)}
						onDrop={(event) => {
							event.preventDefault();
							setHover(false);
							take([...event.dataTransfer.files]);
						}}
						className={cn(
							"m-0 flex min-w-0 flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-8 text-center transition-colors",
							hover
								? "border-ring bg-accent"
								: "border-border-strong bg-background",
						)}
					>
						<FileUpIcon
							strokeWidth={1.5}
							className="size-5 text-muted-foreground"
						/>
						<p className="text-foreground-secondary">{t`Drop a .nc file here`}</p>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => fileInput.current?.click()}
						>
							{t`Choose file`}
						</Button>
						{chooser}
					</fieldset>
					{tooMany && (
						<p role="alert" className="mt-2 text-xs text-destructive">
							{t`Drop one file at a time.`}
						</p>
					)}
				</div>
			)}
			<DialogFooter>
				<Button
					type="button"
					variant="ghost"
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
	const handled = useRef(false);
	useEffect(() => {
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
	}, [id, imported, onSucceeded, onNameTaken, onEnded, summary, title]);

	const steps = [
		t`Waiting`,
		t`Reading the file`,
		t`Saving components`,
		t`Done`,
	];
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
	const shown = ended ? steps.slice(0, 3) : steps;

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

	const lost =
		poll.error && !ended
			? (problemOf(poll.error)?.detail ??
				t`Could not check on the import. It may still be running.`)
			: undefined;
	const detail =
		status === "failed"
			? (imported?.error ?? t`The import failed.`)
			: (problem ?? lost);

	return (
		<div className="grid gap-4">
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
					{shown.map((label, i) => (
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
				{detail !== undefined && (
					<p
						role="alert"
						className="mt-3 rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
					>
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
