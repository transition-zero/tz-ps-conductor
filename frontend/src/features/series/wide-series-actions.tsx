import { DownloadSimpleIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import type { ComponentBody } from "@tz-ps-composer/sdk/generated/model/componentBody";
import type { FieldDescription } from "@tz-ps-composer/sdk/generated/model/fieldDescription";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import {
	getNetworkOutputSeriesCsv,
	getNetworkSeriesCsv,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { useState } from "react";
import type { TypeNames } from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { track } from "#/features/product-tips/track";
import { formatCount, plural } from "#/lib/format-number";
import { progressToast } from "#/lib/progress-toast";
import { saveFile } from "#/lib/save-file";
import { Button } from "#/ui/components/button";
import { ImportSheetDialog } from "./import-sheet-dialog";
import type { SeriesCells, SeriesDraft } from "./series-draft";
import { SaveSeriesDraftDialog } from "./series-draft-bar";
import { outputTable } from "./track-series";

export function saveCsv(fileName: string, text: string) {
	saveFile(fileName, new Blob([text], { type: "text/csv" }));
}

// The server writes the file from the version the board shows, so it holds only saved
// values: with unsaved edits in an input's draft, the draft is saved first and the file
// is written from the version that save leaves current.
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
	const [busy, setBusy] = useState(false);
	const [saving, setSaving] = useState(false);
	const unsaved = Object.values(edits).some(
		(cells) => Object.keys(cells).length > 0,
	);
	const holders = matched.filter((name) => held[name] !== undefined);
	const writeCsv = field.is_output
		? getNetworkOutputSeriesCsv
		: getNetworkSeriesCsv;
	const download = async (at: string) => {
		setBusy(true);
		const progress = progressToast();
		progress.pending(
			`Writing the CSV of ${plural(matched.length, "component")}…`,
			{ dismissible: false },
		);
		try {
			const file = await writeCsv(network.project, network.name, {
				type,
				attribute: field.name,
				components: [...matched],
				version: at,
			});
			saveFile(`${type}-${field.name}.csv`, file);
			if (field.is_output) {
				track("results_downloaded", {
					table: outputTable(type, field.name),
				});
			}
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
					unsaved && draft !== undefined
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
