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
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function DeleteProjectDialog({
	project,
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
		// Leave before dropping the query, or the page refetches a project that is
		// gone and shows "Project not found".
		if (current === project) {
			await navigate({ to: "/projects" });
		}
		queryClient.removeQueries({ queryKey: getGetProjectQueryKey(project) });
		await queryClient.invalidateQueries({
			queryKey: getListProjectsQueryKey(),
		});
		toast.success(`Deleted ${project}.`);
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete {project}?</AlertDialogTitle>
					<AlertDialogDescription>
						This cannot be undone. The project and its description are removed.{" "}
						{project} holds no networks.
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
