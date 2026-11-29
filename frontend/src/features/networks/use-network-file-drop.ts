import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { useImportQueue } from "@/features/networks/use-import-queue";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { refusesOtherFiles } from "@/features/networks/utils";
import type { FileDrop } from "@/features/shell/use-window-drop-handler";
import { toast } from "@/ui/toast";

/** Opens dropped `.nc` files in New network on Import, with the route's project. */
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
		const folder = entries.find((entry) => entry.isDirectory);
		if (folder !== undefined) {
			const name = folder.name;
			toast.add({
				title: t`Couldn't import ${name}.`,
				description: t`Folders can't be imported. Open it and drop the .nc files inside.`,
				type: "error",
			});
			return;
		}
		if (files.length === 0 || refusesOtherFiles(files)) return;
		if (useImportQueue.getState().sending) {
			toast.add({
				title: t`A network is already being created.`,
				type: "error",
			});
			return;
		}
		const store = useNewNetwork.getState();
		if (!store.isOpen) store.open("import", project);
		store.dropFiles(files);
	};

	return { guides, off: !available, project, drop };
}
