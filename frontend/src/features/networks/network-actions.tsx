import { DotsThreeIcon } from "@phosphor-icons/react";
import { type ReactElement, useState } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { DeleteNetworkDialog } from "./delete-network-dialog";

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

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger render={trigger}>
					<DotsThreeIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align={align} className="min-w-48">
					<DropdownMenuItem
						variant="destructive"
						onClick={() => setDeleting(true)}
					>
						Delete network
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<DeleteNetworkDialog
				project={project}
				name={name}
				open={deleting}
				onOpenChange={setDeleting}
			/>
		</>
	);
}
