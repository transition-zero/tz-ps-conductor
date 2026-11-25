import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import {
	getGetImportQueryKey,
	importNetwork,
} from "@tz-ps-conductor/sdk/generated/imports/imports";
import { nextNewName } from "@/features/forms/names";
import {
	rememberUpload,
	type TrayEntry,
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
	const { track, forget, setOpen } = useImportTray.getState();

	const importAs = async (entry: TrayEntry, name: string) => {
		const upload = uploadOf(entry.id);
		if (!upload) return;
		try {
			const accepted = await importNetwork(
				entry.project,
				{ file: upload.file },
				{ name, format: upload.format },
			);
			queryClient.setQueryData(getGetImportQueryKey(accepted.id), accepted);
			rememberUpload(accepted.id, upload.file, upload.format);
			track(accepted);
			forget(entry.id);
		} catch (error) {
			toast.add({
				title: t`Could not import ${name}`,
				description:
					problemOf(error)?.detail ??
					t`The server did not take the file. Try again.`,
				type: "error",
			});
		}
	};

	const reopen = (entry: TrayEntry) => {
		forget(entry.id);
		setOpen(false);
		openDialog("import", entry.project);
	};

	return (
		entry: TrayEntry,
		networkNames: readonly string[],
	): ImportFailureAction => {
		if (entry.failure_reason === "network-exists" && uploadOf(entry.id)) {
			const free = nextNewName(entry.name, networkNames);
			return {
				label: t`Import as ${free}`,
				onClick: () => void importAs(entry, free),
			};
		}
		return {
			label:
				entry.failure_reason === "network-file-unreadable"
					? t`Choose format`
					: t`Try another file`,
			onClick: () => reopen(entry),
		};
	};
}
