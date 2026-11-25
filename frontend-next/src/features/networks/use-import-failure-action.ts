import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import {
	getGetImportQueryKey,
	importNetwork,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { nextNewName } from "@/features/forms/names";
import {
	rememberUpload,
	type TrayEntry,
	takeUpload,
	uploadOf,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

export type ImportFailureAction = { label: string; onClick: () => void };

// What a failed import offers next, as frontend/'s import toasts do.
export function useImportFailureAction() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const openDialog = useNewNetwork((state) => state.open);

	const freeName = async (entry: TrayEntry) => {
		const networks = await queryClient.fetchQuery({
			...getListNetworksQueryOptions(entry.project),
			staleTime: 0,
		});
		return nextNewName(
			entry.name,
			networks.items.map((network) => network.name),
		);
	};

	const importAs = async (entry: TrayEntry) => {
		const upload = takeUpload(entry.id);
		if (!upload) return;
		let name = entry.name;
		try {
			name = await freeName(entry);
			const accepted = await importNetwork(
				entry.project,
				{ file: upload.file },
				{ name, format: upload.format },
			);
			queryClient.setQueryData(getGetImportQueryKey(accepted.id), accepted);
			rememberUpload(accepted.id, upload);
			const { track, forget } = useImportTray.getState();
			track(accepted);
			forget(entry.id);
		} catch (error) {
			rememberUpload(entry.id, upload);
			toast.add({
				title: t`Couldn't import ${name}`,
				description:
					problemOf(error)?.detail ??
					t`The server did not take the file. Try again.`,
				type: "error",
			});
		}
	};

	const reopen = (entry: TrayEntry, file?: File) => {
		const { forget, setOpen } = useImportTray.getState();
		forget(entry.id);
		setOpen(false);
		openDialog("import", entry.project, file);
	};

	return (
		entry: TrayEntry,
		networkNames: readonly string[],
	): ImportFailureAction => {
		const upload = uploadOf(entry.id);
		if (entry.failure_reason === "network-exists" && upload) {
			const free = nextNewName(entry.name, networkNames);
			return {
				label: t`Import as ${free}`,
				onClick: () => void importAs(entry),
			};
		}
		if (entry.failure_reason === "network-file-unreadable")
			return {
				label: t`Choose format`,
				onClick: () => reopen(entry, upload?.file),
			};
		return { label: t`Try another file`, onClick: () => reopen(entry) };
	};
}
