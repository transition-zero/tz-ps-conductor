import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { readProblem } from "#/features/forms/problem";
import { formatCount } from "#/lib/format-number";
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
import { type Solved, solvedNetworkQueryOptions } from "./solved";

// Above this many values (timesteps × components) the download asks first.
const LARGE_DOWNLOAD = 5_000_000;

function saveJson(fileName: string, value: unknown) {
	const url = URL.createObjectURL(
		new Blob([JSON.stringify(value)], { type: "application/json" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

export function DownloadResults({ run, solved }: { run: Run; solved: Solved }) {
	const network = useQuery(solvedNetworkQueryOptions(solved));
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
			saveJson(`run-${run.id}-results.json`, await getRunResults(run.id));
		} catch (error) {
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
