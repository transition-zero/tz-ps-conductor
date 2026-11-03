import { DownloadSimpleIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import type { TypeNames } from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { formatCount, plural } from "#/lib/format-number";
import { progressToast } from "#/lib/progress-toast";
import { saveFile } from "#/lib/save-file";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { Network } from "#/sdk/generated/model/network";
import { getNetworkSeriesCsv } from "#/sdk/generated/networks/networks";
import { Button } from "#/ui/components/button";
import { seriesHeader, writeWideCsv } from "./csv";
import { ImportSheetDialog } from "./import-sheet-dialog";
import type { SeriesCells, SeriesDraft } from "./series-draft";
import { SaveSeriesDraftDialog } from "./series-draft-bar";
import { attributeSeriesQueryOptions } from "./series-read";

export function saveCsv(fileName: string, text: string) {
	saveFile(fileName, new Blob([text], { type: "text/csv" }));
}

export const DOWNLOAD_CAP = 10_000_000;

// The server writes an input's file from the version the board shows, so it holds only
// saved values: with unsaved edits in the draft, the draft is saved first and the file is
// written from the version that save leaves current. An output is read whole from the
// results and written here, its holders only.
export function DownloadMatchedButton({
	network,
	type,
	field,
	matched,
	held,
	edits,
	draft,
	typeNames,
	version,
}: {
	network: Network;
	type: string;
	field: FieldDescription;
	matched: readonly string[];
	held: Readonly<Record<string, number>>;
	edits: Readonly<Record<string, SeriesCells>>;
	draft: SeriesDraft | undefined;
	typeNames: TypeNames;
	version: string;
}) {
	const queryClient = useQueryClient();
	const [busy, setBusy] = useState(false);
	const [saving, setSaving] = useState(false);
	const unsaved = Object.values(edits).some(
		(cells) => Object.keys(cells).length > 0,
	);
	const holders = matched.filter((name) => held[name] !== undefined);
	const downloadOutput = async () => {
		const values = holders.reduce((sum, name) => sum + (held[name] ?? 0), 0);
		if (values > DOWNLOAD_CAP) {
			toast.error(
				`The ${plural(holders.length, "series", "series")} hold ${formatCount(values)} values, over the limit of ${formatCount(DOWNLOAD_CAP)}. Filter to fewer.`,
			);
			return;
		}
		setBusy(true);
		try {
			const read = await queryClient.fetchQuery(
				attributeSeriesQueryOptions(
					{
						project: network.project,
						network: network.name,
						type,
						attribute: field.name,
						version,
					},
					{ steps: (network.timesteps ?? []).length },
					true,
				),
			);
			saveCsv(
				`${type}-${field.name}.csv`,
				writeWideCsv(
					holders.map((name) => seriesHeader(name, field.unit)),
					read.timesteps,
					holders.map((name) => read.series[name]),
				),
			);
		} catch (error) {
			toast.error(readProblem(error)?.detail ?? "Could not read the series.");
		} finally {
			setBusy(false);
		}
	};
	const download = async (at: string) => {
		setBusy(true);
		const progress = progressToast();
		progress.pending(
			`Writing the CSV of ${plural(matched.length, "component")}…`,
			{ dismissible: false },
		);
		try {
			const file = await getNetworkSeriesCsv(network.project, network.name, {
				type,
				attribute: field.name,
				components: [...matched],
				version: at,
			});
			saveFile(`${type}-${field.name}.csv`, file);
			progress.succeed(`Downloaded the CSV of ${field.name}.`);
		} catch (error) {
			progress.fail(
				readProblem(error)?.detail ?? "Could not download the series.",
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			<Button
				variant="outline"
				size="sm"
				disabled={busy || (holders.length === 0 && !unsaved)}
				onClick={() =>
					field.is_output
						? void downloadOutput()
						: unsaved && draft !== undefined
							? setSaving(true)
							: void download(version)
				}
			>
				<DownloadSimpleIcon data-icon="inline-start" />
				Download CSV of the {formatCount(matched.length)} matched
			</Button>
			{draft !== undefined && (
				<SaveSeriesDraftDialog
					network={network}
					draft={draft}
					typeNames={typeNames}
					open={saving}
					onOpenChange={setSaving}
					title="Save the series draft before downloading"
					onSaved={(saved) => void download(saved)}
				/>
			)}
		</>
	);
}

export function ImportSheetButton({
	network,
	type,
	componentType,
	field,
	components,
	held,
	version,
}: {
	network: Network;
	type: string;
	componentType: string;
	field: FieldDescription;
	components: readonly ComponentBody[];
	held: Readonly<Record<string, number>>;
	version: string;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button
				variant="outline"
				size="sm"
				disabled={(network.timesteps ?? []).length === 0}
				onClick={() => setOpen(true)}
			>
				<UploadSimpleIcon data-icon="inline-start" />
				Import a sheet
			</Button>
			<ImportSheetDialog
				network={network}
				type={type}
				componentType={componentType}
				field={field}
				components={components}
				held={held}
				version={version}
				open={open}
				onOpenChange={setOpen}
			/>
		</>
	);
}
