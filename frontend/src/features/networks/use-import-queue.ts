import { plural, t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	getGetImportQueryKey,
	importNetwork,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { create } from "zustand";
import { nextNewName } from "@/features/forms/names";
import {
	rememberUpload,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { stemOf } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

export type QueuedFile = {
	file: File;
	status: "waiting" | "uploading" | "sent" | "refused" | "not-sent";
	// Fixed while the queue sends, so a listing that then holds a sent name does not
	// rename its row.
	name?: string;
	reason?: string;
};

export type QueueJob = {
	project: string;
	framework: string;
	format: string;
	names: Map<File, string>;
	queryClient: QueryClient;
};

type ImportQueue = {
	rows: QueuedFile[];
	sending: boolean;
	stopping: boolean;
	// Set by a clear mid-send: the list goes once the upload in flight is accepted.
	discarding: boolean;
	// How the last send ended, while it left rows behind.
	ended?: { stopped: boolean; sent: number };
	// While rows remain: the project they were sent to, and the names sent there, which
	// a network still importing does not yet hold in the listing.
	kept?: { project: string; names: string[] };
	add: (files: File[]) => void;
	remove: (file: File) => void;
	clear: () => void;
	stop: () => void;
	send: (job: QueueJob) => Promise<void>;
};

const sameFile = (a: File, b: File) =>
	a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

// A list let go of by a retry from the tray says which files it never sent.
const toastNotSent = (rows: QueuedFile[]) => {
	if (rows.length === 0) return;
	const names = rows.map((row) => row.file.name).join(", ");
	toast.add({
		title: plural(rows.length, {
			one: "# file was not sent.",
			other: "# files were not sent.",
		}),
		description: names,
		type: "error",
	});
};

const refusalOf = (error: unknown) =>
	error instanceof ApiError
		? (problemOf(error)?.detail ??
			t`The server did not take the file. Try again.`)
		: t`The connection dropped while uploading.`;

const reasonOf = (error: unknown) =>
	problemOf(error)?.type?.split("/").pop() ||
	(error instanceof ApiError ? "refused" : "connection-dropped");

export const useImportQueue = create<ImportQueue>((set, get) => {
	const patch = (file: File, change: Partial<QueuedFile>) =>
		set(({ rows }) => ({
			rows: rows.map((row) =>
				row.file === file ? { ...row, ...change } : row,
			),
		}));

	// A taken name is sent once more under the next free one, as the names were chosen
	// for the user.
	const upload = async (job: QueueJob, row: QueuedFile, name: string) => {
		try {
			return await importNetwork(
				job.project,
				{ file: row.file },
				{ name, format: job.format },
			);
		} catch (error) {
			if (!(error instanceof ApiError && error.status === 409)) throw error;
			const held = await job.queryClient
				.fetchQuery({
					...getListNetworksQueryOptions(job.project),
					staleTime: 0,
				})
				.then(
					(networks) => networks.items.map((network) => network.name),
					() => [],
				);
			const { rows, kept } = get();
			const others = [
				...rows.flatMap((each) => each.name ?? []),
				...(kept?.project === job.project ? kept.names : []),
			];
			return importNetwork(
				job.project,
				{ file: row.file },
				{
					name: nextNewName(stemOf(row.file), [...held, ...others]),
					format: job.format,
				},
			);
		}
	};

	return {
		rows: [],
		sending: false,
		stopping: false,
		discarding: false,
		add: (files) =>
			set(({ rows }) => {
				const added: QueuedFile[] = [];
				for (const file of files)
					if (![...rows, ...added].some((row) => sameFile(row.file, file)))
						added.push({ file, status: "waiting" });
				return { rows: [...rows, ...added] };
			}),
		remove: (file) =>
			set(({ rows, ended }) => {
				const left = rows.filter((row) => row.file !== file);
				return {
					rows: left,
					ended: left.some((row) => row.status !== "waiting")
						? ended
						: undefined,
					...(left.length === 0 && { kept: undefined }),
				};
			}),
		clear: () => {
			if (get().sending) {
				set({ stopping: true, discarding: true });
				return;
			}
			toastNotSent(get().rows.filter((row) => row.status === "not-sent"));
			set({ rows: [], ended: undefined, kept: undefined });
		},
		stop: () => set({ stopping: true }),
		send: async (job) => {
			set(({ rows }) => ({
				sending: true,
				stopping: false,
				ended: undefined,
				rows: rows.map((row) => ({
					file: row.file,
					status: "waiting",
					name: job.names.get(row.file),
				})),
			}));
			const sentNames: string[] = [];
			// A reload ends every upload not yet sent.
			const warnOnUnload = (event: BeforeUnloadEvent) => event.preventDefault();
			window.addEventListener("beforeunload", warnOnUnload);
			for (;;) {
				const row = get().rows.find((each) => each.status === "waiting");
				if (row === undefined || get().stopping) break;
				patch(row.file, { status: "uploading" });
				try {
					const accepted = await upload(job, row, row.name ?? stemOf(row.file));
					job.queryClient.setQueryData(
						getGetImportQueryKey(accepted.id),
						accepted,
					);
					rememberUpload(accepted.id, { file: row.file, format: job.format });
					useImportTray.getState().track(accepted);
					sentNames.push(accepted.name);
					patch(row.file, { status: "sent", name: accepted.name });
				} catch (error) {
					track("network_imported", {
						framework: job.framework,
						outcome: "failed",
						reason: reasonOf(error),
					});
					patch(row.file, { status: "refused", reason: refusalOf(error) });
				}
			}
			window.removeEventListener("beforeunload", warnOnUnload);
			const { stopping: stopped, discarding, kept } = get();
			if (discarding || !useNewNetwork.getState().isOpen)
				for (const row of get().rows)
					if (row.status === "refused") {
						const name = row.file.name;
						toast.add({
							title: t`Couldn't import ${name}`,
							description: row.reason,
							type: "error",
						});
					}
			if (discarding)
				toastNotSent(get().rows.filter((row) => row.status === "waiting"));
			const left = discarding
				? []
				: get()
						.rows.filter((row) => row.status !== "sent")
						.map((row) => ({
							...row,
							name: undefined,
							status:
								row.status === "waiting" ? ("not-sent" as const) : row.status,
						}));
			set({
				sending: false,
				stopping: false,
				discarding: false,
				rows: left,
				ended:
					left.length === 0 ? undefined : { stopped, sent: sentNames.length },
				kept:
					left.length === 0
						? undefined
						: {
								project: job.project,
								names: [
									...(kept?.project === job.project ? kept.names : []),
									...sentNames,
								],
							},
			});
			if (left.length > 0 || discarding) return;
			// Only a dialog showing this queue closes: not Blank, Copy or a retry opened since.
			const dialog = useNewNetwork.getState();
			if (dialog.tab === "import" && dialog.retry === undefined) dialog.close();
			useImportTray.getState().setOpen(true);
		},
	};
});
