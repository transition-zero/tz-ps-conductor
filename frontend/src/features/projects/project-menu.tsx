import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetProjectQueryKey,
	getListProjectsQueryKey,
	useDeleteProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { holdProject } from "@/features/drafts/draft-lock";
import { forgetProjectOnDelete } from "@/features/drafts/forget-on-delete";
import { RenameDialog } from "@/features/forms/rename-dialog";
import { track } from "@/features/product-tips/track";
import { useProjectAction } from "@/features/projects/use-project-action";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { useRenameProject } from "@/features/projects/use-rename-project";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { isApiNotFound, problemOf } from "@/lib/errors";
import {
	removeListItems,
	removePath,
	updateListItems,
} from "@/lib/query-client";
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
	size = "icon-sm",
	className,
	onRename,
	onDeleted,
}: {
	project: Project;
	size?: "icon-sm" | "icon-lg";
	className?: string;
	onRename?: () => void;
	onDeleted?: () => Promise<void>;
}) {
	const { t } = useLingui();
	const open = (action: "rename" | "delete") =>
		useProjectAction.setState({ action, project, onDeleted });

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size={size}
						aria-label={t`Actions for ${project.name}`}
						className={className}
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-55">
				<DropdownMenuItem
					onClick={() => (onRename ? onRename() : open("rename"))}
				>
					<PencilIcon />
					{t`Rename…`}
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem variant="destructive" onClick={() => open("delete")}>
					<Trash2Icon />
					{t`Delete project…`}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function ProjectMenuDialogs() {
	const { t } = useLingui();
	const { action, project, onDeleted } = useProjectAction();
	const queryClient = useQueryClient();
	const renameProject = useRenameProject();
	const deleteProject = useDeleteProject();
	const refresh = useRefreshLists();
	const path = getListProjectsQueryKey()[0];
	const close = () => useProjectAction.setState({ action: null });
	if (!project) return null;
	const { name, network_count: count } = project;

	const rename = async (to: string) => {
		try {
			const refused = await renameProject(name, to);
			if (refused !== undefined) return refused;
		} catch (error) {
			return (
				problemOf(error)?.detail ?? t`Could not rename the project. Try again.`
			);
		}
		await queryClient.cancelQueries({ queryKey: [path] });
		updateListItems<Project>(queryClient, path, (item) =>
			item.name === name ? { ...item, name: to } : item,
		);
		toast.add({ title: t`Renamed to ${to}`, type: "success" });
		void refresh();
	};

	const remove = async () => {
		const held = await holdProject(name, async () => {
			try {
				await deleteProject.mutateAsync({
					project: name,
					params: count > 0 ? { cascade: true } : undefined,
				});
				track("projects_deleted", { count: 1 });
			} catch (error) {
				if (!isApiNotFound(error)) {
					void refresh();
					return (
						problemOf(error)?.detail ??
						t`Could not delete the project. Try again.`
					);
				}
			}
			return undefined;
		});
		if (!held.ran) return held.why;
		if (held.value !== undefined) return held.value;
		await queryClient.cancelQueries({ queryKey: [path] });
		removeListItems<Project>(queryClient, path, (item) => item.name === name);
		toast.add({ title: t`Deleted ${name}`, type: "success" });
		await useWorkflowDrafts
			.getState()
			.dropProject(name)
			.catch(() =>
				toast.add({
					title: t`Could not remove this project's unsaved workflows in this browser.`,
					type: "error",
				}),
			);
		await onDeleted?.();
		removePath(queryClient, getGetProjectQueryKey(name)[0]);
		queryClient.removeQueries({
			queryKey: getListRunsQueryKey({ project: name }),
		});
		void forgetProjectOnDelete(name);
		void refresh();
	};

	return (
		<>
			<RenameDialog
				open={action === "rename"}
				onOpenChange={close}
				kind="project"
				name={name}
				onRename={rename}
			/>
			<ConfirmDeleteDialog
				open={action === "delete"}
				onOpenChange={close}
				kind="project"
				name={name}
				networks={count}
				onDelete={remove}
			/>
		</>
	);
}
