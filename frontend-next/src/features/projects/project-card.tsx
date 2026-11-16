import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import {
	useDeleteProject,
	useUpdateProject,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { RenameDialog } from "@/components/rename-dialog";
import { UNASSIGNED } from "@/features/projects/constants";
import { ProjectName } from "@/features/projects/project-name";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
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
	const [sheet, setSheet] = useState<"rename" | "delete">();
	const updateProject = useUpdateProject();
	const deleteProject = useDeleteProject();
	const refresh = useRefreshLists();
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
		toast.add({ title: t`Renamed to ${to}`, type: "success" });
		void refresh();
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
