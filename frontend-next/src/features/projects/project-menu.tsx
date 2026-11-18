import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetProjectQueryKey,
	useDeleteProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { RenameDialog } from "@/components/rename-dialog";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { useRenameProject } from "@/features/projects/use-rename-project";
import { problemOf } from "@/lib/errors";
import { removePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { EllipsisIcon, PencilIcon, Trash2Icon } from "@/ui/icons";
import { toast } from "@/ui/toast";

export function ProjectMenu({
	project,
	className,
	onRename,
	onDeleted,
}: {
	project: Project;
	className?: string;
	onRename?: () => void;
	onDeleted?: () => Promise<void>;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [sheet, setSheet] = useState<"rename" | "delete">();
	const renameProject = useRenameProject();
	const deleteProject = useDeleteProject();
	const refresh = useRefreshLists();
	const { name, network_count: count } = project;

	const rename = async (to: string) => {
		try {
			await renameProject(name, to);
		} catch (error) {
			return (
				problemOf(error)?.detail ?? t`Could not rename the project. Try again.`
			);
		}
		toast.add({ title: t`Renamed to ${to}`, type: "success" });
	};

	const remove = async () => {
		try {
			await deleteProject.mutateAsync({
				project: name,
				params: count > 0 ? { cascade: true } : undefined,
			});
		} catch (error) {
			void refresh();
			return (
				problemOf(error)?.detail ?? t`Could not delete the project. Try again.`
			);
		}
		toast.add({ title: t`Deleted ${name}`, type: "success" });
		await onDeleted?.();
		removePath(queryClient, getGetProjectQueryKey(name)[0]);
		void refresh();
	};

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={t`Actions for ${name}`}
							className={className}
						/>
					}
				>
					<EllipsisIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-48">
					<DropdownMenuItem
						onClick={() => (onRename ? onRename() : setSheet("rename"))}
					>
						<PencilIcon />
						{t`Rename…`}
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						variant="destructive"
						onClick={() => setSheet("delete")}
					>
						<Trash2Icon />
						{t`Delete project…`}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<RenameDialog
				open={sheet === "rename"}
				onOpenChange={() => setSheet(undefined)}
				kind="project"
				name={name}
				onRename={rename}
			/>
			<ConfirmDeleteDialog
				open={sheet === "delete"}
				onOpenChange={() => setSheet(undefined)}
				kind="project"
				name={name}
				networks={count}
				onDelete={remove}
			/>
		</>
	);
}
