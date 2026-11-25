import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getGetImportQueryKey } from "@tz-ps-conductor/sdk/generated/imports/imports";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	type TrayEntry,
	useImportTray,
} from "@/features/networks/use-import-tray";

/** Opens an imported network's Overview and forgets its tray entry. */
export function useOpenImported() {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	return (
		entry: Pick<TrayEntry, "id" | "project" | "name">,
		known?: NetworkImport,
	) => {
		const { forget, setOpen } = useImportTray.getState();
		const imported =
			known ??
			queryClient.getQueryData<NetworkImport>(getGetImportQueryKey(entry.id));
		forget(entry.id);
		setOpen(false);
		void navigate({
			to: "/projects/$project/networks/$name",
			params: { project: entry.project, name: entry.name },
			state: (previous) => ({ ...previous, imported }),
		});
	};
}
