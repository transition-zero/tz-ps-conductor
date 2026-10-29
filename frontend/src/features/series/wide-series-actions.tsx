import { DownloadSimpleIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { typeLabel } from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { formatCount, plural } from "#/lib/format-number";
import { progressToast } from "#/lib/progress-toast";
import { saveFile } from "#/lib/save-file";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { Network } from "#/sdk/generated/model/network";
import { Button } from "#/ui/components/button";
import { seriesHeader, writeWideCsv } from "./csv";
import { ImportSheetDialog } from "./import-sheet-dialog";
import { withEditedValues } from "./series-cells";
import type { SeriesCells } from "./series-draft";
import {
	attributeSeriesQueryOptions,
	readAttributeSeries,
} from "./series-read";
import { PAGE_SIZE } from "./series-set";

export function saveCsv(fileName: string, text: string) {
	saveFile(fileName, new Blob([text], { type: "text/csv" }));
}

export const DOWNLOAD_CAP = 10_000_000;

// Only the matched components that hold a series are columns, so the file reads
// back through Upload for all as unchanged. Every page is read at the first's version.
// The draft's cells go over the saved values, and a matched component the draft gives
// a series is a column too, blank where the draft sets nothing.
export function DownloadMatchedButton({
	network,
	type,
	field,
	matched,
	held,
	edits,
	version,
}: {
	network: Network;
	type: string;
	field: FieldDescription;
	matched: readonly string[];
	held: Readonly<Record<string, number>>;
	edits: Readonly<Record<string, SeriesCells>>;
	version?: string;
}) {
	const [busy, setBusy] = useState(false);
	const holders = matched.filter((name) => held[name] !== undefined);
	const written = matched.filter(
		(name) =>
			held[name] !== undefined || Object.keys(edits[name] ?? {}).length > 0,
	);
	const download = async () => {
		const values = holders.reduce((sum, name) => sum + (held[name] ?? 0), 0);
		if (values > DOWNLOAD_CAP) {
			toast.error(
				`The ${plural(holders.length, "series", "series")} hold ${formatCount(values)} values, over the limit of ${formatCount(DOWNLOAD_CAP)}. Filter to fewer.`,
			);
			return;
		}
		setBusy(true);
		const progress = progressToast();
		try {
			const columns = new Map<string, ExtendedFloat[]>();
			let timesteps = network.timesteps ?? [];
			let pinned = version;
			for (let first = 0; first < holders.length; first += PAGE_SIZE) {
				progress.pending(
					`Reading ${formatCount(first)} of ${plural(holders.length, "series", "series")}…`,
					{ dismissible: false },
				);
				const names = holders.slice(first, first + PAGE_SIZE);
				const read = await readAttributeSeries(
					{
						project: network.project,
						network: network.name,
						type,
						attribute: field.name,
						version: pinned,
						components: names,
					},
					names.length,
				);
				pinned = read.version_id;
				timesteps = read.timesteps;
				for (const [name, values] of Object.entries(read.series)) {
					columns.set(name, values);
				}
			}
			saveCsv(
				`${type}-${field.name}.csv`,
				writeWideCsv(
					written.map((name) => seriesHeader(name, field.unit)),
					timesteps,
					written.map((name) =>
						withEditedValues(
							columns.get(name) ?? new Array<ExtendedFloat>(timesteps.length),
							edits[name] ?? {},
						),
					),
				),
			);
			progress.succeed(
				`Downloaded ${plural(written.length, "series", "series")}.`,
			);
		} catch (error) {
			progress.fail(readProblem(error)?.detail ?? "Could not read the series.");
		} finally {
			setBusy(false);
		}
	};
	return (
		<Button
			variant="outline"
			size="sm"
			disabled={busy || written.length === 0}
			onClick={() => void download()}
		>
			<DownloadSimpleIcon data-icon="inline-start" />
			Download CSV of the {formatCount(matched.length)} matched
		</Button>
	);
}

export function DownloadAllButton({
	network,
	type,
	field,
	components,
	version,
}: {
	network: Network;
	type: string;
	field: FieldDescription;
	components: readonly string[] | undefined;
	version?: string;
}) {
	const queryClient = useQueryClient();
	const downloadAll = async (names: readonly string[]) => {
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
					names.length,
					field.is_output,
				),
			);
			saveCsv(
				`${type}-${field.name}.csv`,
				writeWideCsv(
					names.map((name) => seriesHeader(name, field.unit)),
					read.timesteps,
					names.map((name) => read.series[name]),
				),
			);
		} catch (error) {
			toast.error(readProblem(error)?.detail ?? "Could not read the series.");
		}
	};
	return (
		<Button
			variant="outline"
			size="sm"
			disabled={
				(network.timesteps ?? []).length === 0 || components === undefined
			}
			onClick={() => components && void downloadAll(components)}
		>
			<DownloadSimpleIcon data-icon="inline-start" />
			Download all {typeLabel(type)}
		</Button>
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
