import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { apiUrl } from "@tz-ps-conductor/sdk/client";
import {
	getGetExportFileUrl,
	getGetExportQueryOptions,
} from "@tz-ps-conductor/sdk/generated/exports/exports";
import { useEffect, useRef } from "react";
import { EXPORT_POLL_MS } from "@/features/networks/constants";
import {
	type ExportEntry,
	startedHere,
	takeStarted,
	useExportTray,
} from "@/features/networks/use-export-tray";
import { isFinished } from "@/features/networks/utils";
import { problemOf } from "@/lib/errors";
import { downloadFile } from "@/lib/save-file";
import { toast } from "@/ui/toast";

export function ExportTrackers() {
	const entries = useExportTray((state) => state.entries);
	return (
		entries
			// Another tab can store the end first; the tab that started it still saves the file.
			.filter((entry) => !isFinished(entry.status) || startedHere(entry.id))
			.map((entry) => <TrackedExport key={entry.id} id={entry.id} />)
	);
}

// Polls an export the tray lists, and saves its file in the tab that started it.
function TrackedExport({ id }: { id: ExportEntry["id"] }) {
	const saves = startedHere(id);
	const { t } = useLingui();
	const {
		data: exported,
		error,
		errorUpdateCount,
	} = useQuery(
		getGetExportQueryOptions(id, {
			query: {
				retry: false,
				networkMode: "always",
				refetchInterval: (query) =>
					query.state.data && isFinished(query.state.data.status)
						? false
						: EXPORT_POLL_MS,
				// A hidden tab or a minimised window still saves the file it started.
				refetchIntervalInBackground: saves,
			},
		}),
	);

	const countedErrors = useRef(errorUpdateCount);
	useEffect(() => {
		const failures = errorUpdateCount - countedErrors.current;
		if (failures <= 0) return;
		countedErrors.current = errorUpdateCount;
		const { markUnknown, pollFailed } = useExportTray.getState();
		if (problemOf(error)?.type === "/problems/export-not-found") {
			takeStarted(id);
			markUnknown(id);
		} else for (let i = 0; i < failures; i++) pollFailed(id);
	}, [id, error, errorUpdateCount]);

	useEffect(() => {
		if (!exported) return;
		const { update, markSaved } = useExportTray.getState();
		update(exported);
		if (!isFinished(exported.status) || !takeStarted(exported.id)) return;
		if (exported.status !== "succeeded" || !exported.has_file) return;
		downloadFile(apiUrl(getGetExportFileUrl(exported.id)), exported.file_name);
		markSaved(exported.id);
		const file = exported.file_name;
		toast.add({ title: t`Exported ${file}`, type: "success" });
	}, [exported, t]);

	return null;
}
