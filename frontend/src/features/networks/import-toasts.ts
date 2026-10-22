import type { QueryClient } from "@tanstack/react-query";
import { nextNewName } from "#/features/forms/names";
import { readProblem } from "#/features/forms/problem";
import { progressToast } from "#/lib/progress-toast";
import { importNetwork } from "#/sdk/generated/imports/imports";
import type { NetworkImport } from "#/sdk/generated/model/networkImport";
import { getListNetworksQueryKey } from "#/sdk/generated/networks/networks";
import {
	freshNetworkNames,
	importFailureWords,
	lostImportWords,
	settleImport,
} from "./network-import";

export interface ImportRequest {
	project: string;
	file: File;
	name: string;
	framework: string;
}

export interface ImportToastContext {
	queryClient: QueryClient;
	openNetwork: (imported: NetworkImport) => void;
}

export interface ImportToast {
	importing(): void;
	land(imported: NetworkImport): Promise<void>;
	refused(error: unknown): void;
	lost(error: unknown): void;
}

export function importToast(
	request: ImportRequest,
	context: ImportToastContext,
): ImportToast {
	const shown = progressToast();
	return {
		importing() {
			shown.pending(`Importing ${request.file.name}.`);
		},
		async land(imported) {
			if (imported.status === "succeeded") {
				await context.queryClient.invalidateQueries({
					queryKey: getListNetworksQueryKey(request.project),
				});
				shown.succeed(`Imported ${imported.name}.`, {
					action: {
						label: "Open",
						onClick: () => context.openNetwork(imported),
					},
				});
				return;
			}
			const failed = `Could not import ${imported.file_name}.`;
			const description = importFailureWords(imported);
			if (imported.failure_reason !== "network-exists") {
				shown.fail(failed, { description });
				return;
			}
			let names: string[];
			try {
				names = await freshNetworkNames(context.queryClient, request.project);
			} catch {
				shown.fail(failed, { description });
				return;
			}
			const free = nextNewName(imported.name, names);
			shown.fail(failed, {
				description,
				action: {
					label: `Import as ${free}`,
					onClick: () =>
						void importInBackground({ ...request, name: free }, context),
				},
			});
		},
		refused(error) {
			shown.fail(`Could not import ${request.file.name}.`, {
				description:
					readProblem(error)?.detail ??
					"The server did not take the file. Try again.",
			});
		},
		lost(error) {
			shown.fail(lostImportWords(error));
		},
	};
}

export async function importInBackground(
	request: ImportRequest,
	context: ImportToastContext,
): Promise<void> {
	const shown = importToast(request, context);
	shown.importing();
	let accepted: NetworkImport;
	try {
		accepted = await importNetwork(
			request.project,
			{ file: request.file },
			{ name: request.name, framework: request.framework },
		);
	} catch (error) {
		shown.refused(error);
		return;
	}
	try {
		await shown.land(await settleImport(accepted));
	} catch (error) {
		shown.lost(error);
	}
}
