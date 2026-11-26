import { apiUrl } from "@tz-ps-conductor/sdk/client";
import {
	cancelExport,
	exportNetwork,
	getExport,
	getGetExportFileUrl,
} from "@tz-ps-conductor/sdk/generated/exports/exports";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkExport } from "@tz-ps-conductor/sdk/generated/model/networkExport";
import type { NetworkFileFormat } from "@tz-ps-conductor/sdk/generated/model/networkFileFormat";
import { toast } from "sonner";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { type ProgressToast, progressToast } from "#/lib/progress-toast";
import { downloadFile } from "#/lib/save-file";
import { settleJob } from "#/lib/settle-job";
import { buildFailureView, type FailureView } from "./failure-detail";
import { showFailureDetail } from "./failure-opener";

export interface ExportRequest {
	network: Network;
	format: NetworkFileFormat;
}

export function exportLabel(format: NetworkFileFormat): string {
	return `Export as ${format.title} (${format.file_extension})`;
}

export async function exportInBackground(
	request: ExportRequest,
): Promise<void> {
	const shown = progressToast();
	const { name } = request.network;
	shown.pending(`Exporting ${name}.`);
	let accepted: NetworkExport;
	try {
		accepted = await submitExport(request);
	} catch (error) {
		shown.fail(`Could not export ${name}.`, {
			description: refusedExportWords(error),
		});
		return;
	}
	shown.pending(`Exporting ${name}.`, {
		action: { label: "Cancel", onClick: () => void stopExport(accepted) },
	});
	try {
		land(await settleJob(accepted, getExport), shown, request);
	} catch (error) {
		shown.fail(lostExportWords(error));
	}
}

const REFUSAL: Record<string, string> = {
	"export-finished": "The export had finished, so it was not cancelled.",
};

// Its own toast for a refusal: the click closed the progress toast, and the poll shows
// the outcome of a cancel the server took.
async function stopExport(accepted: NetworkExport): Promise<void> {
	try {
		await cancelExport(accepted.id);
	} catch (error) {
		const refusal = readRefusal(error);
		if (refusal !== undefined) {
			toast.error(refusal);
		} else {
			toastProblem(error, `Could not cancel the export of ${accepted.name}.`);
		}
	}
}

function readRefusal(error: unknown): string | undefined {
	const problem = readProblem(error);
	return problem === undefined ? undefined : REFUSAL[problemSlug(problem)];
}

function submitExport({
	network,
	format,
}: ExportRequest): Promise<NetworkExport> {
	return exportNetwork(network.project, network.name, {
		format: format.format,
		...(network.version_id != null && { version: network.version_id }),
	});
}

function land(
	exported: NetworkExport,
	shown: ProgressToast,
	request: ExportRequest,
) {
	if (exported.status === "succeeded") {
		landTheFile(exported, shown, request);
		return;
	}
	if (exported.status === "cancelled") {
		shown.finish(`The export of ${exported.name} was cancelled.`);
		return;
	}
	// The toast's action opens the detail whenever the server said more than the
	// sentence here: where the writer refused the network, or its own words.
	const view = buildExportFailureView(exported);
	shown.fail(`Could not export ${exported.name}.`, {
		description: view.words,
		...(hasMoreToShow(view) && {
			action: {
				label: "Show details",
				onClick: () => showFailureDetail(view),
			},
		}),
	});
}

function hasMoreToShow(view: FailureView): boolean {
	return view.problems.length > 0 || view.technical !== undefined;
}

// The server deletes the file after a full download and at a restart, so the export
// says whether it is still there. A plain link, so the browser writes the file to disk
// while it arrives.
function landTheFile(
	exported: NetworkExport,
	shown: ProgressToast,
	request: ExportRequest,
) {
	if (!exported.has_file) {
		shown.fail(
			`The file of ${exported.file_name} is no longer on the server.`,
			{
				action: {
					label: "Export again",
					onClick: () => void exportInBackground(request),
				},
			},
		);
		return;
	}
	downloadFile(apiUrl(getGetExportFileUrl(exported.id)), exported.file_name);
	shown.succeed(`Exported ${exported.file_name}.`);
}

function refusedExportWords(error: unknown): string {
	return (
		readProblem(error)?.detail ??
		"The server did not start the export. Try again."
	);
}

function lostExportWords(error: unknown): string {
	return (
		readProblem(error)?.detail ??
		"Could not check on the export. It may still be running."
	);
}

export function buildExportFailureView(exported: NetworkExport): FailureView {
	return buildFailureView({
		title: `Could not export ${exported.name}`,
		words: exportFailureWords(exported),
		problems: exported.problems,
		error: errorWorthShowing(exported),
	});
}

// Only these two failures hold a text of their own: the writer's reason for a network it
// refused, and the limit a write went over. Every other reason answers a fixed sentence
// that says no more than the words above, which a view would then show twice.
const REASONS_WITH_THEIR_OWN_TEXT: ReadonlyArray<
	NetworkExport["failure_reason"]
> = ["network-file-unwritable", "out-of-memory"];

function errorWorthShowing(exported: NetworkExport): string | null | undefined {
	return REASONS_WITH_THEIR_OWN_TEXT.includes(exported.failure_reason)
		? exported.error
		: null;
}

function exportFailureWords(exported: NetworkExport): string {
	switch (exported.failure_reason) {
		case "network-file-unwritable":
			return `${exported.framework} could not write this network to a file.`;
		case "out-of-memory":
			return "The export ran out of memory.";
		case "project-not-found":
			return "The project was deleted while the export waited.";
		case "network-not-found":
			return "The network was deleted or renamed while the export waited.";
		case "version-not-found":
			return "The version was deleted while the export waited.";
		case "unknown-file-format":
			return "The server can no longer write this format.";
		case "dispatch-error":
			return "The server could not start the export. Try again.";
		default:
			return "The export failed. The server log says why.";
	}
}
