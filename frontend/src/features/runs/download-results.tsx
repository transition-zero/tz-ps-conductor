import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { readProblem } from "#/features/forms/problem";
import {
	type VersionRef,
	versionBodyQueryOptions,
} from "#/features/versions/version-body";
import { formatCount } from "#/lib/format-number";
import { saveFile } from "#/lib/save-file";
import type { Capability } from "#/sdk/generated/model/capability";
import type { Run } from "#/sdk/generated/model/run";
import { getRunResults } from "#/sdk/generated/runs/runs";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Button } from "#/ui/components/button";
import {
	currentNetworkQueryOptions,
	isReplacedProblem,
	REPLACED_NOTE,
} from "./solved";

// Above this many values (timesteps × components) the download asks first.
const LARGE_DOWNLOAD = 5_000_000;

export function DownloadResults({
	run,
	solved,
	history,
}: {
	run: Run;
	solved: VersionRef;
	history: Capability;
}) {
	const queryClient = useQueryClient();
	const network = useQuery(versionBodyQueryOptions(solved));
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	const values =
		network.data === undefined
			? undefined
			: (network.data.timesteps?.length ?? 0) *
				Object.values(network.data.component_counts ?? {}).reduce(
					(sum, count) => sum + count,
					0,
				);

	const download = async () => {
		setAsking(false);
		setBusy(true);
		try {
			saveFile(
				`run-${run.id}-results.json`,
				new Blob([JSON.stringify(await getRunResults(run.id))], {
					type: "application/json",
				}),
			);
		} catch (error) {
			if (!history.is_available && isReplacedProblem(error)) {
				toast.error(
					history.reason === "git-not-installed"
						? `${REPLACED_NOTE} ${history.detail}`
						: REPLACED_NOTE,
				);
				void queryClient.invalidateQueries(currentNetworkQueryOptions(solved));
				return;
			}
			toast.error(
				readProblem(error)?.detail ?? "Could not download the results.",
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<Button
				variant="outline"
				disabled={busy}
				onClick={() =>
					values !== undefined && values > LARGE_DOWNLOAD
						? setAsking(true)
						: void download()
				}
			>
				<DownloadSimpleIcon data-icon="inline-start" />
				Download results (JSON)
			</Button>
			<AlertDialog open={asking} onOpenChange={setAsking}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Download the results?</AlertDialogTitle>
						<AlertDialogDescription>
							This download holds about {formatCount(values ?? 0)} values and
							may take a while.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<Button onClick={() => void download()}>Download</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
