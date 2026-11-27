import { t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	getGetImportQueryKey,
	importNetwork,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { create } from "zustand";
import { nameInUse, nextNewName } from "@/features/forms/names";
import {
	rememberUpload,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { problemOf } from "@/lib/errors";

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
	format: string;
	names: string[];
	queryClient: QueryClient;
};

type ImportQueue = {
	rows: QueuedFile[];
	sending: boolean;
	stopping: boolean;
	// How the last send ended, while it left rows behind.
	ended?: { stopped: boolean; sent: number };
	add: (files: File[]) => void;
	remove: (file: File) => void;
	clear: () => void;
	stop: () => void;
	send: (job: QueueJob) => Promise<void>;
};

const sameFile = (a: File, b: File) =>
	a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

export const stemOf = (file: File) => file.name.replace(/\.[^.]*$/, "");

/** The network each row becomes: its fixed name, or its stem made free of the
 * project's names and the rows above it. */
export function queueNames(rows: QueuedFile[], held: readonly string[]) {
	const names: string[] = [];
	for (const row of rows) {
		const taken = [...held, ...names];
		const stem = stemOf(row.file);
		names.push(
			row.name ??
				(nameInUse(stem, taken) === undefined
					? stem
					: nextNewName(stem, taken)),
		);
	}
	return names;
}

const refusalOf = (error: unknown) =>
	error instanceof ApiError
		? (problemOf(error)?.detail ??
			t`The server did not take the file. Try again.`)
		: t`The connection dropped while uploading.`;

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
			const others = get().rows.flatMap((each) => each.name ?? []);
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
				return { rows: left, ended: left.length === 0 ? undefined : ended };
			}),
		clear: () => set({ rows: [], ended: undefined }),
		stop: () => set({ stopping: true }),
		send: async (job) => {
			set(({ rows }) => ({
				sending: true,
				stopping: false,
				ended: undefined,
				rows: rows.map((row, i) => ({
					file: row.file,
					status: "waiting",
					name: job.names[i],
				})),
			}));
			let sent = 0;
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
					sent += 1;
					patch(row.file, { status: "sent", name: accepted.name });
				} catch (error) {
					patch(row.file, { status: "refused", reason: refusalOf(error) });
				}
			}
			const stopped = get().stopping;
			const left = get()
				.rows.filter((row) => row.status !== "sent")
				.map((row) => ({
					...row,
					name: undefined,
					status: row.status === "waiting" ? ("not-sent" as const) : row.status,
				}));
			set({
				sending: false,
				stopping: false,
				rows: left,
				ended: left.length === 0 ? undefined : { stopped, sent },
			});
			if (left.length > 0) return;
			useNewNetwork.getState().close();
			useImportTray.getState().setOpen(true);
		},
	};
});
