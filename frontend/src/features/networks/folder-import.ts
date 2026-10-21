import type { QueryClient } from "@tanstack/react-query";
import { importNetwork } from "#/sdk/generated/imports/imports";
import type { NetworkImport } from "#/sdk/generated/model/networkImport";
import { getListNetworksQueryKey } from "#/sdk/generated/networks/networks";
import {
	importFailureWords,
	lostImportWords,
	refusedUploadWords,
	settleImport,
} from "./network-import";

export type FolderImportStatus =
	| { state: "waiting" }
	| { state: "uploading" }
	| { state: "importing" }
	| { state: "imported"; imported: NetworkImport }
	| { state: "failed"; reason: string };

export interface FolderImportFile {
	file: File;
	name: string;
}

export interface FolderImportTarget {
	project: string;
	framework: string;
	queryClient: QueryClient;
}

export function hasEnded(status: FolderImportStatus): boolean {
	return status.state === "imported" || status.state === "failed";
}

async function land(
	accepted: NetworkImport,
	{ project, queryClient }: FolderImportTarget,
): Promise<FolderImportStatus> {
	try {
		const imported = await settleImport(accepted);
		if (imported.status !== "succeeded") {
			return { state: "failed", reason: importFailureWords(imported) };
		}
		await queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		});
		return { state: "imported", imported };
	} catch (error) {
		return { state: "failed", reason: lostImportWords(error) };
	}
}

// One upload at a time, in the order given, so the first network is ready soonest;
// each import's poll runs on while the next file uploads.
export async function importFiles(
	files: readonly FolderImportFile[],
	target: FolderImportTarget,
	onStatus: (index: number, status: FolderImportStatus) => void,
): Promise<void> {
	const landing: Promise<void>[] = [];
	for (const [index, { file, name }] of files.entries()) {
		onStatus(index, { state: "uploading" });
		let accepted: NetworkImport;
		try {
			accepted = await importNetwork(
				target.project,
				{ file },
				{ name, framework: target.framework },
			);
		} catch (error) {
			onStatus(index, { state: "failed", reason: refusedUploadWords(error) });
			continue;
		}
		onStatus(index, { state: "importing" });
		landing.push(
			land(accepted, target).then((status) => onStatus(index, status)),
		);
	}
	await Promise.all(landing);
}
