import { DotsThreeIcon } from "@phosphor-icons/react";
import { type ReactElement, useState } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { DeleteNetworkDialog } from "./delete-network-dialog";
import { SaveAsNetworkDialog } from "./save-as-network-dialog";

export function NetworkActions({
	project,
	name,
	trigger,
	align = "end",
}: {
	project: string;
	name: string;
	trigger: ReactElement;
	align?: "start" | "end";
}) {
	const [deleting, setDeleting] = useState(false);
	const [copying, setCopying] = useState(false);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger render={trigger}>
					<DotsThreeIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align={align} className="min-w-48">
					<DropdownMenuItem onClick={() => setCopying(true)}>
						Save as new network…
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						variant="destructive"
						onClick={() => setDeleting(true)}
					>
						Delete network
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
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
