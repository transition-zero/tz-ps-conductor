import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { useNewNetwork } from "@/features/networks/use-new-network";
import type { FileDrop } from "@/features/shell/use-window-drop-handler";
import { toast } from "@/ui/toast";

/** Opens a dropped `.nc` file in New network on Import, with the route's project. */
export function useNetworkFileDrop() {
	const { t } = useLingui();
	const { project } = useParams({ strict: false });
	const capability = useQuery(getGetCapabilitiesQueryOptions()).data
		?.network_files;
	const available = capability?.is_available !== false;
	// Only once known: the overlay is read on dragenter and would outlive a late "no".
	const guides = capability?.is_available === true;

	const drop = ({ files, entries }: FileDrop) => {
		if (!available) {
			toast.add({ title: capability?.detail, type: "error" });
			return;
		}
		const [file] = files;
		if (
			file === undefined ||
			files.length > 1 ||
			entries.some((entry) => entry.isDirectory)
		) {
			toast.add({
				title: plural(files.length, {
					one: "Couldn't import # file.",
					other: "Couldn't import # files.",
				}),
				description: t`Drop one .nc file at a time.`,
				type: "error",
			});
			return;
		}
		const store = useNewNetwork.getState();
		if (store.isOpen) store.dropFile(file);
		else store.open("import", project, file);
	};

	return { guides, off: !available, project, drop };
}
