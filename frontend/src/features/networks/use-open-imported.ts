import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getGetImportQueryOptions } from "@tz-ps-conductor/sdk/generated/imports/imports";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	type TrayEntry,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { invalidatePath, removePath } from "@/lib/query-client";

// Another tab may have seen the import end while this tab's cache still holds it running.
const succeededIn = (imported: NetworkImport | undefined) =>
	imported?.status === "succeeded" ? imported : undefined;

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
			succeededIn(queryClient.getQueryData(options.queryKey)) ??
			(await queryClient
				.fetchQuery({
					...options,
					staleTime: 0,
					retry: false,
					networkMode: "always",
				})
				.catch(() => undefined));
		forget(entry.id);
		setOpen(false);
		// Another tab may have landed the import, leaving this tab's cache of a network
		// deleted under this name.
		const networkPath = getGetNetworkQueryKey(entry.project, entry.name)[0];
		removePath(queryClient, networkPath);
		void invalidatePath(queryClient, networkPath);
		void navigate({
			to: "/projects/$project/networks/$name",
			params: { project: entry.project, name: entry.name },
			state: (previous) => ({ ...previous, imported }),
		});
	};
}
