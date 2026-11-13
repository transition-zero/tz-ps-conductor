import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import { getListAllNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	getListProjectsQueryKey,
	useDeleteProject,
	useUpdateProject,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { getListRunsQueryKey } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { RenameDialog } from "@/components/rename-dialog";
import { UNASSIGNED } from "@/features/projects/constants";
import { ProjectName } from "@/features/projects/project-name";
import { problemOf } from "@/lib/errors";
import { invalidatePath, setListItems } from "@/lib/query-client";
import { useRelativeTime } from "@/lib/relative-time";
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

export function ProjectCard({ project }: { project: Project }) {
	const { t } = useLingui();
	const relative = useRelativeTime();
	const count = project.network_count;
	const updated = relative(project.last_updated_at);
	return (
		<div className="group/card relative">
			<Link
				to="/projects/$project"
				params={{ project: project.name }}
				className="flex min-h-29 flex-col justify-between gap-3 rounded-xl border bg-card px-4 py-3.5 transition-colors group-hover/card:border-border-strong"
			>
				<span className="truncate pe-8 text-base font-medium">
					<ProjectName name={project.name} />
				</span>
				<span className="text-xs text-muted-foreground">
					{t`${plural(count, { one: "# network", other: "# networks" })} · Updated ${updated}`}
				</span>
			</Link>
			{project.name !== UNASSIGNED && <ProjectMenu project={project} />}
		</div>
	);
}

function ProjectMenu({ project }: { project: Project }) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [sheet, setSheet] = useState<"rename" | "delete">();
	const deleteProject = useDeleteProject();
	const { name, network_count: count } = project;

	const refresh = () =>
		Promise.all(
			[
				getListProjectsQueryKey()[0],
				getListAllNetworksQueryKey()[0],
				getListRunsQueryKey()[0],
			].map((path) => invalidatePath(queryClient, path)),
		);

	const updateProject = useUpdateProject({
		mutation: {
			onMutate: async ({ project, data: { name: to = project } }) => {
				const restore = await Promise.all([
					setListItems<Project>(
						queryClient,
						getListProjectsQueryKey(),
						(item) => (item.name === project ? { ...item, name: to } : item),
					),
					setListItems<NetworkSummary>(
						queryClient,
						getListAllNetworksQueryKey(),
						(item) =>
							item.project === project ? { ...item, project: to } : item,
					),
				]);
				return () => {
					for (const undo of restore) undo();
				};
			},
			onError: (error, _variables, restore) => {
				restore?.();
				toast.add({
					title:
						problemOf(error)?.detail ??
						t`Could not rename the project. Try again.`,
					type: "error",
				});
			},
			onSuccess: (_project, { data: { name: to } }) =>
				toast.add({ title: t`Renamed to ${to}`, type: "success" }),
			onSettled: refresh,
		},
	});

	const rename = (to: string) =>
		updateProject.mutate({ project: name, data: { name: to } });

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
							className="absolute end-2 top-2 opacity-0 transition-opacity group-hover/card:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
						/>
					}
				>
					<EllipsisIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-48">
					<DropdownMenuItem onClick={() => setSheet("rename")}>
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
				title={t`Rename project`}
				name={name}
				onRename={rename}
			/>
			<ConfirmDeleteDialog
				open={sheet === "delete"}
				onOpenChange={() => setSheet(undefined)}
				title={t`Delete ${name}?`}
				body={
					count > 0
						? t`This deletes ${name} and its ${plural(count, { one: "# network", other: "# networks" })}, with all their versions. It cannot be undone.`
						: t`This cannot be undone. The project and its description are removed.`
				}
				typed={count > 0 ? name : undefined}
				onDelete={remove}
			/>
		</>
	);
}
