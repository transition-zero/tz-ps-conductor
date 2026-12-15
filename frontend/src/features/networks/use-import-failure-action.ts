import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import {
	getGetImportQueryKey,
	importNetwork,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { nextNewName } from "@/features/forms/names";
import { trackRefusedUpload } from "@/features/networks/track-refused-upload";
import { useImportQueue } from "@/features/networks/use-import-queue";
import {
	rememberUpload,
	type TrayEntry,
	uploadOf,
	useImportTray,
} from "@/features/networks/use-import-tray";
import {
	type ImportRetry,
	useNewNetwork,
} from "@/features/networks/use-new-network";
import { problemOf } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";
import { toast } from "@/ui/toast";

export type ImportFailureAction = {
	label: string;
	onClick: () => void;
	disabled?: boolean;
};

export function useImportFailureAction() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const openDialog = useNewNetwork((state) => state.open);
	const retrying = useImportTray((state) => state.retrying);

	const freeName = async (entry: TrayEntry) => {
		const networks = await queryAgainIfCancelled(queryClient, {
			...getListNetworksQueryOptions(entry.project),
			staleTime: 0,
		});
		return nextNewName(
			entry.name,
			networks.items.map((network) => network.name),
		);
	};

	const importAs = async (entry: TrayEntry) => {
		const upload = uploadOf(entry.id);
		const { retrying, setRetrying } = useImportTray.getState();
		if (!upload || retrying.includes(entry.id)) return;
		setRetrying(entry.id, true);
		let name = entry.name;
		try {
			name = await freeName(entry);
			const accepted = await importNetwork(
				entry.project,
				{ file: upload.file },
				{ name, format: upload.format },
			).catch((error: unknown) => {
				trackRefusedUpload(upload.framework, error);
				throw error;
			});
			queryClient.setQueryData(getGetImportQueryKey(accepted.id), accepted);
			rememberUpload(accepted.id, upload);
			const { track, forget } = useImportTray.getState();
			track(accepted);
			forget(entry.id);
		} catch (error) {
			toast.add({
				title: t`Couldn't import ${name}`,
				description:
					problemOf(error)?.detail ??
					t`The server did not take the file. Try again.`,
				type: "error",
			});
		} finally {
			setRetrying(entry.id, false);
		}
	};

	// The failed entry stays listed until the import that replaces it is accepted.
	const reopen = (entry: TrayEntry, retry: Omit<ImportRetry, "replaces">) => {
		useImportTray.getState().setOpen(false);
		useImportQueue.getState().clear();
		openDialog("import", entry.project, { replaces: entry.id, ...retry });
	};

	return (
		entry: TrayEntry,
		networkNames: readonly string[],
	): ImportFailureAction => {
		const upload = uploadOf(entry.id);
		const fileName = entry.file_name;
		if (entry.failure_reason === "network-exists") {
			const free = nextNewName(entry.name, networkNames);
			return {
				label: t`Import as ${free}`,
				// After a reload the file is gone: the panel asks for it again.
				onClick: () =>
					upload
						? void importAs(entry)
						: reopen(entry, { name: free, fileName }),
				disabled: retrying.includes(entry.id),
			};
		}
		if (entry.failure_reason === "network-file-unreadable")
			return {
				label: t`Choose format`,
				onClick: () =>
					reopen(entry, { name: entry.name, fileName, file: upload?.file }),
			};
		return {
			label: t`Try another file`,
			onClick: () => reopen(entry, { name: entry.name }),
		};
	};
}
