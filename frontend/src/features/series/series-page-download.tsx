import { useLingui } from "@lingui/react/macro";
import {
	getNetworkOutputSeriesCsv,
	getNetworkSeriesCsv,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useId, useState } from "react";
import { track } from "@/features/product-tips/track";
import { seriesTable } from "@/features/series/utils";
import { problemOf } from "@/lib/errors";
import { saveFile } from "@/lib/save-file";
import { Button } from "@/ui/button";
import { Download } from "@/ui/icons";
import { toast } from "@/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export interface SeriesPageDownloadProps {
	project: string;
	network: string;
	type: string;
	componentType: string;
	attribute: string;
	output: boolean;
	// The matched components' saved names, in the page's order.
	components: readonly string[];
	// The version the page shows, which the server writes the file from.
	version: string;
	// Whether the draft holds what a file of saved values would leave out.
	unsaved: boolean;
	// Whether everything the matches depend on has been read.
	ready: boolean;
}

export function SeriesPageDownload({
	project,
	network,
	type,
	componentType,
	attribute,
	output,
	components,
	version,
	unsaved,
	ready,
}: SeriesPageDownloadProps) {
	const { t } = useLingui();
	const id = useId();
	const [busy, setBusy] = useState(false);
	const download = async () => {
		setBusy(true);
		try {
			const write = output ? getNetworkOutputSeriesCsv : getNetworkSeriesCsv;
			const file = await write(project, network, {
				type,
				attribute,
				components: [...components],
				version,
			});
			saveFile(`${type}-${attribute}.csv`, file);
			track("results_exported", {
				what: "series",
				table: seriesTable(componentType, attribute),
			});
		} catch (error) {
			toast.add({
				title: t`Could not download the series.`,
				description: problemOf(error)?.detail,
				type: "error",
			});
		} finally {
			setBusy(false);
		}
	};
	const reason = unsaved ? t`Save the draft before downloading.` : undefined;
	return (
		<>
			{reason !== undefined && (
				<span id={`${id}-reason`} hidden>
					{reason}
				</span>
			)}
			<Tooltip disabled={reason === undefined}>
				<TooltipTrigger
					render={
						// A native disabled button takes no pointer, so its reason could not
						// be shown.
						<Button
							variant="outline"
							disabled={busy || !ready || unsaved || components.length === 0}
							focusableWhenDisabled
							aria-describedby={
								reason === undefined ? undefined : `${id}-reason`
							}
							className="border-primary text-primary hover:text-primary aria-disabled:opacity-50"
							onClick={() => void download()}
						/>
					}
				>
					<Download />
					{t`Download CSV`}
				</TooltipTrigger>
				<TooltipContent>{reason}</TooltipContent>
			</Tooltip>
		</>
	);
}
