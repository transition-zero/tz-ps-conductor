import { useLingui } from "@lingui/react/macro";
import { useMakeWorkflowCopy } from "@/features/workflows/use-make-workflow-copy";
import { useRenameWorkflow } from "@/features/workflows/use-rename-workflow";
import { useWorkflowWriting } from "@/features/workflows/use-workflow-writing";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { CopyIcon, EllipsisIcon, PencilIcon } from "@/ui/icons";

export function WorkflowMenu({
	project,
	name,
	isDraft,
	versionId,
}: {
	project: string;
	name: string;
	isDraft: boolean;
	versionId?: string;
}) {
	const { t } = useLingui();
	const isWriting = useWorkflowWriting(project, name);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button variant="ghost" size="icon" aria-label={t`Workflow menu`} />
				}
			>
				<EllipsisIcon strokeWidth={1.75} />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="w-max max-w-(--available-width) min-w-55"
			>
				<DropdownMenuItem
					disabled={isWriting}
					onClick={() =>
						useRenameWorkflow.getState().open({ project, name, isDraft })
					}
				>
					<PencilIcon />
					{t`Rename…`}
				</DropdownMenuItem>
				{!isDraft && (
					<DropdownMenuItem
						onClick={() =>
							useMakeWorkflowCopy.getState().open({ project, name, versionId })
						}
					>
						<CopyIcon />
						{t`Make a copy…`}
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
