import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getGetImportQueryOptions } from "@tz-ps-conductor/sdk/generated/imports/imports";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	type TrayEntry,
	useImportTray,
} from "@/features/networks/use-import-tray";

/** Opens an imported network's Overview, with its Imported tile, and forgets its tray entry. */
export function useOpenImported() {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	return async (
		entry: Pick<TrayEntry, "id" | "project" | "name">,
		known?: NetworkImport,
	) => {
		const { forget, setOpen } = useImportTray.getState();
		const options = getGetImportQueryOptions(entry.id);
		const imported =
			known ??
			queryClient.getQueryData(options.queryKey) ??
			(await queryClient
				.fetchQuery({ ...options, retry: false, networkMode: "always" })
				.catch(() => undefined));
		forget(entry.id);
		setOpen(false);
		void navigate({
			to: "/projects/$project/networks/$name",
			params: { project: entry.project, name: entry.name },
			state: (previous) => ({ ...previous, imported }),
		});
	};
}
