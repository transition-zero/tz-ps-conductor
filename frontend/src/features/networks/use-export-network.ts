import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useExportNetwork as useSubmitExport } from "@tz-ps-conductor/sdk/generated/exports/exports";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	rememberStarted,
	useExportTray,
} from "@/features/networks/use-export-tray";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

export type ExportRequest = {
	project: string;
	name: string;
	format: string;
	title: string;
	// Left out, the server exports the current version.
	version?: string;
};

/** Starts an export and lists it in the Activity tray; a refused start toasts the server's detail. */
export function useExportNetwork() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const submit = useSubmitExport();
	return async ({ project, name, format, title, version }: ExportRequest) => {
		try {
			const exported = await submit.mutateAsync({
				project,
				name,
				params: { format, ...(version !== undefined && { version }) },
			});
			rememberStarted(exported.id);
			const versionNumber =
				queryClient
					.getQueryData(
						getListNetworkVersionsQueryOptions(project, name).queryKey,
					)
					?.items.find((listed) => listed.version_id === exported.version_id)
					?.version_number ?? null;
			useExportTray
				.getState()
				.track(exported, { title, version_number: versionNumber });
			return true;
		} catch (error) {
			toast.add({
				title: t`Could not export ${name}`,
				description:
					problemOf(error)?.detail ??
					t`The server could not start the export. Try again.`,
				type: "error",
			});
			return false;
		}
	};
}
