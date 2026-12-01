import { useLingui } from "@lingui/react/macro";
import {
	getNetworkOutputSeriesCsv,
	getNetworkSeriesCsv,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { track } from "@/features/product-tips/track";
import { seriesTable } from "@/features/series/utils";
import { problemOf } from "@/lib/errors";
import { saveFile } from "@/lib/save-file";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, Download } from "@/ui/icons";
import { toast } from "@/ui/toast";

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
	const { t, i18n } = useLingui();
	const [busy, setBusy] = useState(false);
	const count = i18n.number(components.length);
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
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={<Button variant="outline" disabled={busy} />}
			>
				<Download />
				{t`Download`}
				<ChevronDown className="text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuItem
					disabled={!ready || unsaved || components.length === 0}
					onClick={() => void download()}
				>
					{t`CSV of the ${count} matched`}
				</DropdownMenuItem>
				{unsaved && (
					<p className="max-w-60 px-2 py-1.5 text-foreground-secondary text-xs">
						{t`Save the draft before downloading.`}
					</p>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
