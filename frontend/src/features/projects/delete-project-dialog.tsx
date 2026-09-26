import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { toast } from "sonner";
import {
	getGetProjectQueryKey,
	getListProjectsQueryKey,
	useDeleteProject,
} from "#/sdk/generated/projects/projects";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { readProblem } from "./problem";

export interface DeleteProjectDialogProps {
	project: string;
	networkCount?: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function DeleteProjectDialog({
	project,
	networkCount,
	open,
	onOpenChange,
}: DeleteProjectDialogProps) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const { project: current } = useParams({ strict: false });
	const deleteProject = useDeleteProject();

	const confirm = async () => {
		onOpenChange(false);
		try {
			await deleteProject.mutateAsync({ project });
		} catch (error) {
			toast.error(readProblem(error)?.detail ?? `Could not delete ${project}.`);
			return;
		}
		// The listing refreshes before leaving, or the projects page answers the
		// cached one that still holds the project. The project's own query goes only
		// after leaving: a re-render of the still-mounted page would refetch the
		// deleted project and throw to the error state.
		await queryClient.invalidateQueries({
			queryKey: getListProjectsQueryKey(),
		});
		if (current === project) {
			await navigate({ to: "/projects" });
		}
		queryClient.removeQueries({ queryKey: getGetProjectQueryKey(project) });
		toast.success(`Deleted ${project}.`);
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete {project}?</AlertDialogTitle>
					<AlertDialogDescription>
						This cannot be undone. The project and its description are removed.
						{networkCount === 0 && ` ${project} holds no networks.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" onClick={confirm}>
						Delete
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
