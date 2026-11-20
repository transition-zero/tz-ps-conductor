import { DownloadSimpleIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getNetworkOutputSeriesCsv,
	getNetworkSeriesCsv,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type RefObject, useState } from "react";
import { savedName } from "#/features/components/draft/record";
import { SaveDraftDialog } from "#/features/components/save/save-draft-dialog";
import { readProblem } from "#/features/forms/problem";
import { track } from "#/features/product-tips/track";
import { formatCount, plural } from "#/lib/format-number";
import { progressToast } from "#/lib/progress-toast";
import { saveFile } from "#/lib/save-file";
import { Button } from "#/ui/components/button";
import { ImportSheetDialog } from "./import-sheet-dialog";
import { pastedFile, usePastedText } from "./pasted-file";
import type { SeriesCells } from "./series-draft";
import { outputTable } from "./track-series";

export function saveCsv(fileName: string, text: string) {
	saveFile(fileName, new Blob([text], { type: "text/csv" }));
}

// The server writes the file from the version the board shows, so it holds only saved
// values: with unsaved edits to the input in the draft, or a matched `drafted` component
// that the draft creates, the whole draft is saved first and the file is written from
// the version that save leaves current, under the names it gave the matched components.
const NONE: readonly string[] = [];

export function DownloadMatchedButton({
	network,
	type,
	field,
	matched,
	drafted = NONE,
	held,
	edits,
	version,
}: {
	network: Network;
	type: string;
	field: FieldDescription;
	matched: readonly string[];
	drafted?: readonly string[];
	held: Readonly<Record<string, number>>;
	edits: Readonly<Record<string, SeriesCells>>;
	version: string;
}) {
	const [busy, setBusy] = useState(false);
	const [saving, setSaving] = useState(false);
	const unsaved =
		drafted.length > 0 ||
		Object.values(edits).some((cells) => Object.keys(cells).length > 0);
	const holders = matched.filter((name) => held[name] !== undefined);
	const writeCsv = field.is_output
		? getNetworkOutputSeriesCsv
		: getNetworkSeriesCsv;
	const download = async (at: string, components: readonly string[]) => {
		setBusy(true);
		const progress = progressToast();
		progress.pending(
			`Writing the CSV of ${plural(components.length, "component")}…`,
			{ dismissible: false },
		);
		try {
			const file = await writeCsv(network.project, network.name, {
				type,
				attribute: field.name,
				components: [...components],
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
				disabled={
					busy ||
					(!unsaved &&
						(field.is_output ? holders.length : matched.length) === 0)
				}
				onClick={() =>
					unsaved ? setSaving(true) : void download(version, matched)
				}
			>
				<DownloadSimpleIcon data-icon="inline-start" />
				Download CSV of the {formatCount(matched.length + drafted.length)}{" "}
				matched
			</Button>
			<SaveDraftDialog
				project={network.project}
				network={network.name}
				heading="Save the draft before downloading"
				open={saving}
				onOpenChange={setSaving}
				onSaved={(saved, draft) =>
					void download(
						saved,
						[...matched, ...drafted].flatMap(
							(name) => savedName(draft, { type, name }) ?? [],
						),
					)
				}
			/>
		</>
	);
}

export function ImportSheetButton({
	network,
	type,
	componentType,
	field,
	components,
	unsaved,
	held,
	version,
	pasteScope,
	pasteIntoDraft,
}: {
	network: Network;
	type: string;
	componentType: string;
	field: FieldDescription;
	components: readonly ComponentBody[];
	unsaved?: readonly string[];
	held: Readonly<Record<string, number>>;
	version: string;
	// Where a paste no grid takes opens the dialog with the pasted rows.
	pasteScope: RefObject<HTMLElement | null>;
	// True where it wrote the paste into the draft; false leaves it to the dialog.
	pasteIntoDraft: (text: string) => boolean;
}) {
	const [open, setOpen] = useState(false);
	const [pasted, setPasted] = useState<File>();
	usePastedText(
		pasteScope,
		(network.timesteps ?? []).length === 0
			? undefined
			: (text) => {
					if (!pasteIntoDraft(text)) {
						setPasted(pastedFile(text));
						setOpen(true);
					}
				},
		true,
	);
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
				{...(unsaved !== undefined && { unsaved })}
				held={held}
				version={version}
				{...(pasted !== undefined && { pasted })}
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (!next) {
						setPasted(undefined);
					}
				}}
			/>
		</>
	);
}
