import {
	DownloadSimpleIcon,
	FileCsvIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { typeLabel } from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { saveFile } from "#/features/runs/save-file";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { Network } from "#/sdk/generated/model/network";
import { Button } from "#/ui/components/button";
import { seriesHeader, writeWideCsv } from "./csv";
import { attributeSeriesQueryOptions } from "./series-read";
import { WideUploadDialog } from "./wide-upload-dialog";

export interface WideTemplate {
	fileName: string;
	headers: string[];
}

export function saveCsv(fileName: string, text: string) {
	saveFile(fileName, new Blob([text], { type: "text/csv" }));
}

export function wideTemplate(
	type: string,
	field: FieldDescription,
	components: readonly string[],
): WideTemplate {
	return {
		fileName: `${type}-${field.name}-template.csv`,
		headers: components.map((name) => seriesHeader(name, field.unit)),
	};
}

export function WideTemplateButton({
	template,
	labels,
}: {
	template: WideTemplate | undefined;
	labels: readonly string[];
}) {
	return (
		<Button
			variant="outline"
			size="sm"
			disabled={template === undefined || labels.length === 0}
			onClick={() =>
				template &&
				saveCsv(template.fileName, writeWideCsv(template.headers, labels))
			}
		>
			<FileCsvIcon data-icon="inline-start" />
			Download template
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

export function UploadAllButton({
	network,
	type,
	componentType,
	field,
	components,
}: {
	network: Network;
	type: string;
	componentType: string;
	field: FieldDescription;
	components: readonly string[] | undefined;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button
				variant="outline"
				size="sm"
				disabled={
					(network.timesteps ?? []).length === 0 || components === undefined
				}
				onClick={() => setOpen(true)}
			>
				<UploadSimpleIcon data-icon="inline-start" />
				Upload for all {typeLabel(type)}…
			</Button>
			<WideUploadDialog
				network={network}
				type={type}
				componentType={componentType}
				field={field}
				open={open}
				onOpenChange={setOpen}
			/>
		</>
	);
}
