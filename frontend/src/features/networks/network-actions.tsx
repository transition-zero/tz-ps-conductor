import { DotsThreeIcon, SpinnerIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkFileFormat } from "@tz-ps-conductor/sdk/generated/model/networkFileFormat";
import { type ReactElement, useState } from "react";
import { exportableFormatsQueryOptions } from "#/features/capabilities/capabilities";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { DeleteNetworkDialog } from "./delete-network-dialog";
import { exportInBackground, exportLabel } from "./network-export";
import { NewNetworkDialog } from "./new-network-dialog";
import { SaveAsNetworkDialog } from "./save-as-network-dialog";

export function NetworkActions({
	network,
	trigger,
	align = "end",
}: {
	network: Network;
	trigger: ReactElement;
	align?: "start" | "end";
}) {
	const { project, name } = network;
	const [deleting, setDeleting] = useState(false);
	const [copying, setCopying] = useState(false);
	const [renaming, setRenaming] = useState(false);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger render={trigger}>
					<DotsThreeIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align={align} className="min-w-60">
					<DropdownMenuItem onClick={() => setRenaming(true)}>
						Rename network…
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => setCopying(true)}>
						Save as new network…
					</DropdownMenuItem>
					<ExportItems network={network} />
					<DropdownMenuSeparator />
					<DropdownMenuItem
						variant="destructive"
						onClick={() => setDeleting(true)}
					>
						Delete network
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<NewNetworkDialog
				project={project}
				renaming={name}
				open={renaming}
				onOpenChange={setRenaming}
			/>
			<SaveAsNetworkDialog
				project={project}
				name={name}
				open={copying}
				onOpenChange={setCopying}
			/>
			<DeleteNetworkDialog
				project={project}
				name={name}
				open={deleting}
				onOpenChange={setDeleting}
			/>
		</>
	);
}

function ExportItems({ network }: { network: Network }) {
	const read = useQuery(exportableFormatsQueryOptions(network.framework));
	if (read.data !== undefined) {
		return <ExportFormatItems network={network} formats={read.data} />;
	}
	if (read.isError) {
		return (
			<ExportFormatsNotRead
				isRetrying={read.isFetching}
				onRetry={() => void read.refetch()}
			/>
		);
	}
	return <ReadingExportFormats />;
}

function ExportFormatItems({
	network,
	formats,
}: {
	network: Network;
	formats: NetworkFileFormat[];
}) {
	if (formats.length === 0) {
		return null;
	}
	return (
		<>
			<DropdownMenuSeparator />
			{formats.map((format) => (
				<DropdownMenuItem
					key={format.format}
					onClick={() => void exportInBackground({ network, format })}
				>
					{exportLabel(format)}
				</DropdownMenuItem>
			))}
		</>
	);
}

function ExportFormatsNotRead({
	isRetrying,
	onRetry,
}: {
	isRetrying: boolean;
	onRetry: () => void;
}) {
	return (
		<>
			<DropdownMenuSeparator />
			<DropdownMenuGroup>
				<DropdownMenuLabel className="text-destructive">
					Could not read which files this server exports.
				</DropdownMenuLabel>
				<DropdownMenuItem
					closeOnClick={false}
					disabled={isRetrying}
					onClick={onRetry}
				>
					Try again
				</DropdownMenuItem>
			</DropdownMenuGroup>
		</>
	);
}

function ReadingExportFormats() {
	return (
		<>
			<DropdownMenuSeparator />
			<DropdownMenuItem disabled>
				<SpinnerIcon aria-hidden className="animate-spin" />
				Reading which files this server exports.
			</DropdownMenuItem>
		</>
	);
}
