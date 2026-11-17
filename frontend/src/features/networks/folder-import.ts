import type { QueryClient } from "@tanstack/react-query";
import { importNetwork } from "@tz-ps-composer/sdk/generated/imports/imports";
import type { NetworkImport } from "@tz-ps-composer/sdk/generated/model/networkImport";
import { getListNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import { nextNewName } from "#/features/forms/names";
import { problemSlug, readProblem } from "#/features/forms/problem";
import {
	freshNetworkNames,
	importFailureWords,
	lostImportWords,
	netcdfFormat,
	refusedUploadWords,
	settleImport,
} from "./network-import";

export type FolderImportStatus =
	| { state: "waiting" }
	| { state: "uploading" }
	| { state: "importing" }
	| { state: "imported"; imported: NetworkImport }
	// `retryAs` is the next free name, offered when the name was taken.
	| { state: "failed"; reason: string; retryAs?: string }
	| { state: "stopped" };

export interface FolderImportJob {
	file: File;
	name: string;
	project: string;
	framework: string;
	queryClient: QueryClient;
	report: (status: FolderImportStatus) => void;
}

const MOVED_WORDS =
	"The file was moved, changed or deleted after the folder was read.";

export function hasEnded(status: FolderImportStatus): boolean {
	return (
		status.state === "imported" ||
		status.state === "failed" ||
		status.state === "stopped"
	);
}

// A browser refuses to read a chosen file that has since changed or gone, and its
// upload would otherwise fail as a bare network error.
async function readable(file: File): Promise<boolean> {
	try {
		await file.slice(0, 1).arrayBuffer();
		return true;
	} catch {
		return false;
	}
}

async function freeName(job: FolderImportJob): Promise<string | undefined> {
	try {
		return nextNewName(
			job.name,
			await freshNetworkNames(job.queryClient, job.project),
		);
	} catch {
		return undefined;
	}
}

async function refused(
	error: unknown,
	job: FolderImportJob,
): Promise<FolderImportStatus> {
	const problem = readProblem(error);
	const taken =
		problem !== undefined && problemSlug(problem) === "network-exists";
	return {
		state: "failed",
		reason: refusedUploadWords(error),
		retryAs: taken ? await freeName(job) : undefined,
	};
}

async function land(
	accepted: NetworkImport,
	job: FolderImportJob,
): Promise<FolderImportStatus> {
	try {
		const imported = await settleImport(accepted);
		if (imported.status !== "succeeded") {
			return {
				state: "failed",
				reason: importFailureWords(imported),
				retryAs:
					imported.failure_reason === "network-exists"
						? await freeName(job)
						: undefined,
			};
		}
		await job.queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(job.project),
		});
		return { state: "imported", imported };
	} catch (error) {
		return { state: "failed", reason: lostImportWords(error) };
	}
}

// One upload at a time, each taken from `next` once the one before it is accepted,
// so the first network is ready soonest; each import's poll runs on while the next
// file uploads. Resolves when `next` has no more, before the polls end.
export async function importFiles(
	next: () => FolderImportJob | undefined,
): Promise<void> {
	for (let job = next(); job !== undefined; job = next()) {
		job.report({ state: "uploading" });
		if (!(await readable(job.file))) {
			job.report({ state: "failed", reason: MOVED_WORDS });
			continue;
		}
		let accepted: NetworkImport;
		try {
			accepted = await importNetwork(
				job.project,
				{ file: job.file },
				{ name: job.name, format: netcdfFormat(job.framework) },
			);
		} catch (error) {
			job.report(await refused(error, job));
			continue;
		}
		job.report({ state: "importing" });
		void land(accepted, job).then(job.report);
	}
}
