import type { QueryClient } from "@tanstack/react-query";
import { importNetwork } from "@tz-ps-composer/sdk/generated/imports/imports";
import type { NetworkImport } from "@tz-ps-composer/sdk/generated/model/networkImport";
import { getListNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import { nextNewName } from "#/features/forms/names";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { progressToast } from "#/lib/progress-toast";
import {
	freshNetworkNames,
	importFailureWords,
	lostImportWords,
	netcdfFormat,
	refusedUploadWords,
	settleImport,
} from "./network-import";

export interface ImportRequest {
	project: string;
	file: File;
	name: string;
	framework: string;
	description?: string;
}

export interface ImportToastContext {
	queryClient: QueryClient;
	openNetwork: (imported: NetworkImport) => void;
	// Offered when the framework cannot read the file.
	chooseFramework?: () => void;
}

export interface ImportToast {
	importing(): void;
	land(imported: NetworkImport): Promise<void>;
	refused(error: unknown): Promise<void>;
	lost(error: unknown): void;
}

export function importToast(
	request: ImportRequest,
	context: ImportToastContext,
): ImportToast {
	const shown = progressToast();
	const importAs = async () => {
		const free = nextNewName(
			request.name,
			await freshNetworkNames(context.queryClient, request.project),
		);
		return {
			label: `Import as ${free}`,
			onClick: () =>
				void importInBackground({ ...request, name: free }, context),
		};
	};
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
			if (imported.failure_reason === "network-exists") {
				shown.fail(failed, {
					description,
					action: await importAs().catch(() => undefined),
				});
				return;
			}
			const { chooseFramework } = context;
			shown.fail(failed, {
				description,
				...(imported.failure_reason === "network-file-unreadable" &&
				chooseFramework !== undefined
					? { action: { label: "Choose framework", onClick: chooseFramework } }
					: {}),
			});
		},
		async refused(error) {
			const problem = readProblem(error);
			const failed = `Could not import ${request.file.name}.`;
			const description = refusedUploadWords(error);
			const taken =
				problem !== undefined && problemSlug(problem) === "network-exists";
			shown.fail(failed, {
				description,
				...(taken ? { action: await importAs().catch(() => undefined) } : {}),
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
			{
				name: request.name,
				format: netcdfFormat(request.framework),
				...(request.description !== undefined
					? { description: request.description }
					: {}),
			},
		);
	} catch (error) {
		await shown.refused(error);
		return;
	}
	try {
		await shown.land(await settleImport(accepted));
	} catch (error) {
		shown.lost(error);
	}
}
