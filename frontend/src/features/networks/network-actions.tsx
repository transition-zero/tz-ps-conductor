import { DotsThreeIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import { type ReactElement, useState } from "react";
import { exportableFormatsQueryOptions } from "#/features/capabilities/capabilities";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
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
	const { data: formats = [] } = useQuery(
		exportableFormatsQueryOptions(network.framework),
	);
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
