import { DotsThreeIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { Button } from "#/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { DeleteProjectDialog } from "./delete-project-dialog";
import { plural } from "./plural";
import { projectLabel } from "./reserved-project";

// `networkCount` is undefined while the networks are loading or could not be
// listed; delete waits for a count of zero rather than risk the API's refusal.
export function DeleteProjectItem({
	project,
	networkCount,
	onSelect,
}: {
	project: string;
	networkCount: number | undefined;
	onSelect: () => void;
}) {
	if (networkCount === 0) {
		return (
			<DropdownMenuItem variant="destructive" onClick={onSelect}>
				Delete project
			</DropdownMenuItem>
		);
	}
	return (
		<Tooltip>
			<TooltipTrigger render={<div />}>
				<DropdownMenuItem disabled>Delete project</DropdownMenuItem>
			</TooltipTrigger>
			<TooltipContent side="left" className="max-w-64">
				{networkCount === undefined ? (
					<>
						Delete is available once {projectLabel(project)}'s networks are
						listed.
					</>
				) : (
					<>
						{projectLabel(project)} holds {plural(networkCount, "network")}.
						Delete {networkCount === 1 ? "it" : "them"} first.
					</>
				)}
			</TooltipContent>
		</Tooltip>
	);
}

export function ProjectActions({
	project,
	networkCount,
}: {
	project: string;
	networkCount: number;
}) {
	const [deleting, setDeleting] = useState(false);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							variant="outline"
							size="icon-lg"
							aria-label="Project actions"
						/>
					}
				>
					<DotsThreeIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-48">
					<DeleteProjectItem
						project={project}
						networkCount={networkCount}
						onSelect={() => setDeleting(true)}
					/>
				</DropdownMenuContent>
			</DropdownMenu>
			<DeleteProjectDialog
				project={project}
				networkCount={networkCount}
				open={deleting}
				onOpenChange={setDeleting}
			/>
		</>
	);
}
