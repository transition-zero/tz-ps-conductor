import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getListProjectsQueryKey,
	useDeleteProject,
	useUpdateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { RenameDialog } from "@/components/rename-dialog";
import { useProjectAction } from "@/features/projects/use-project-action";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
import { removeListItems, updateListItems } from "@/lib/query-client";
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
}: {
	project: Project;
	className?: string;
}) {
	const { t } = useLingui();
	const open = (action: "rename" | "delete") =>
		useProjectAction.setState({ action, project });

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Actions for ${project.name}`}
						className={className}
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-48">
				<DropdownMenuItem onClick={() => open("rename")}>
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
	const { action, project } = useProjectAction();
	const queryClient = useQueryClient();
	const updateProject = useUpdateProject();
	const deleteProject = useDeleteProject();
	const refresh = useRefreshLists();
	const path = getListProjectsQueryKey()[0];
	const close = () => useProjectAction.setState({ action: null });
	if (!project) return null;
	const { name, network_count: count } = project;

	const rename = async (to: string) => {
		try {
			await updateProject.mutateAsync({ project: name, data: { name: to } });
		} catch (error) {
			void refresh();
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
		await queryClient.cancelQueries({ queryKey: [path] });
		removeListItems<Project>(queryClient, path, (item) => item.name === name);
		deleteProject
			.mutateAsync({
				project: name,
				params: count > 0 ? { cascade: true } : undefined,
			})
			.then(
				() => toast.add({ title: t`Deleted ${name}`, type: "success" }),
				(error) => {
					const detail = problemOf(error)?.detail;
					toast.add({
						title: detail
							? t`Could not delete ${name}: ${detail}`
							: t`Could not delete ${name}. Try again.`,
						type: "error",
					});
				},
			)
			.finally(() => void refresh());
		return undefined;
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
