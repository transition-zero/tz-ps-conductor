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
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model/capabilities";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetProjectQueryKey,
	getListProjectsQueryKey,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useEffect, useRef, useState } from "react";
import { MAX_IMPORT_BYTES } from "@/features/networks/constants";
import {
	NewNetworkFields,
	NewNetworkFieldsInfo,
	NewNetworkFieldsProblem,
} from "@/features/networks/new-network-fields";
import { useNewNetwork } from "@/features/networks/use-new-network";
import type { NewNetworkFieldsState } from "@/features/networks/use-new-network-fields";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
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

const isSettled = (imported: NetworkImport | undefined) =>
	imported !== undefined &&
	imported.status !== "queued" &&
	imported.status !== "running";

function useImport(id: string) {
	return useQuery(
		getGetImportQueryOptions(id, {
			query: {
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

function useImportedSummary() {
	const { t } = useLingui();
	return (imported: NetworkImport) => {
		const network = imported.network;
		if (!network) return undefined;
		const buses = network.component_counts?.buses ?? 0;
		const lines = network.component_counts?.lines ?? 0;
		const snapshots = network.timesteps?.length ?? 0;
		return [
			t`${plural(buses, { one: "# bus", other: "# buses" })}`,
			t`${plural(lines, { one: "# line", other: "# lines" })}`,
			t`${plural(snapshots, { one: "# snapshot", other: "# snapshots" })}`,
		].join(" · ");
	};
}

/** Polls an import left running when the dialog closed, and toasts how it ended. */
export function ImportNetworkPanelBackground({
	id,
	onSettled,
}: {
	id: string;
	onSettled: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const summary = useImportedSummary();
	const title = useImportedTitle();
	const imported = useImport(id).data;
	const settled = isSettled(imported);
	const told = useRef(false);

	useEffect(() => {
		if (!settled || !imported || told.current) return;
		told.current = true;
		if (imported.status === "succeeded") {
			landImported(queryClient, imported);
			const shown = toast.add({
				title: title(imported),
				description: summary(imported),
				type: "success",
				actionProps: {
					children: t`Open`,
					onClick: () => {
						toast.close(shown);
						void navigate({
							to: "/projects/$project/networks/$name",
							params: { project: imported.project, name: imported.name },
							state: (previous) => ({ ...previous, imported }),
						});
					},
				},
			});
		} else if (imported.status === "failed") {
			toast.add({
				title: t`Could not import ${imported.name}`,
				description: imported.error ?? undefined,
				type: "error",
			});
		}
		onSettled();
	}, [settled, imported, queryClient, navigate, summary, title, onSettled, t]);

	return null;
}

// The import names a format, and only the server knows which ones it reads.
function findImportFormat(
	capabilities: Capabilities | undefined,
	framework: string,
	fileName: string,
) {
	return capabilities?.network_files.formats?.find(
		(format) =>
			format.can_import &&
			format.framework.toLowerCase() === framework.toLowerCase() &&
			fileName.toLowerCase().endsWith(format.file_extension.toLowerCase()),
	);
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
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const refreshLists = useRefreshLists();
	const importNetwork = useImportNetwork();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { destination } = fields;
	const fileInput = useRef<HTMLInputElement>(null);
	const [tooMany, setTooMany] = useState(false);
	const [hover, setHover] = useState(false);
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
		setTooMany(false);
	}, [active]);

	const form = useForm({
		defaultValues: { file: null as File | null },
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
				const accepted = await importNetwork.mutateAsync({
					project,
					data: { file: value.file },
					params: {
						name,
						format,
						...(description !== "" && { description }),
					},
				});
				queryClient.setQueryData(getGetImportQueryKey(accepted.id), accepted);
				// The dialog left with its page before the 202, so only the background can
				// watch the import.
				if (!mounted.current) {
					useNewNetwork.getState().toBackground(accepted.id);
					return;
				}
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

	const stem = file?.name.replace(/\.[^.]*$/, "") ?? "";
	const suggestion =
		!destination.networksSettled || stem === ""
			? undefined
			: fields.freeName(stem);

	const take = (files: File[]) => {
		if (files.length > 1) {
			setTooMany(true);
			return;
		}
		const chosen = files[0];
		if (!chosen) return;
		setTooMany(false);
		setProblem(undefined);
		form.setFieldValue("file", chosen);
		// A name in error gives way to the new file's.
		if (fields.nameError !== undefined) fields.form.resetField("name");
	};

	const refusal = !file
		? undefined
		: !file.name.toLowerCase().endsWith(".nc")
			? t`${file.name} is not a .nc file.`
			: file.size > MAX_IMPORT_BYTES
				? t`The file is larger than 1 GiB, the most the server takes.`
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
				name={name.trim()}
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
					form.reset();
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

	const size = !file
		? ""
		: file.size > 1e6
			? t`${i18n.number(file.size / 1e6, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} MB`
			: t`${i18n.number(Math.max(1, Math.round(file.size / 1e3)))} kB`;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (ready && !isSubmitting) void form.handleSubmit();
			}}
			className="grid gap-4"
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
							"h-37 w-full flex-col gap-2 rounded-xl border-2 border-dashed text-sm font-normal whitespace-normal",
							hover
								? "border-ring bg-accent"
								: "border-border-strong bg-background",
						)}
					>
						<span className="flex size-10 items-center justify-center rounded-full border bg-card text-primary">
							<FileUpIcon className="size-4.5" />
						</span>
						<span className="font-semibold">
							{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
							<Trans>
								Drop a network file here, or{" "}
								<span className="text-primary underline underline-offset-3">
									browse
								</span>
							</Trans>
							{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
						</span>
						<span className="text-foreground-secondary">{t`PyPSA netCDF (.nc)`}</span>
					</Button>
					{chooser}
					{tooMany && (
						<p role="alert" className="mt-2 text-xs text-destructive">
							{t`Drop one file at a time.`}
						</p>
					)}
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
		// Once the dialog closes on a running import, its background watcher owns it.
		if (!isOpen) handled.current = true;
		if (!imported || !isSettled(imported) || handled.current) return;
		handled.current = true;
		if (imported.status === "succeeded") {
			onSucceeded(imported);
			toast.add({
				title: title(imported),
				description: summary(imported),
				type: "success",
			});
		} else if (imported.failure_reason === "network-exists")
			onNameTaken(imported);
		else onEnded();
	}, [isOpen, imported, onSucceeded, onNameTaken, onEnded, summary, title]);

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
