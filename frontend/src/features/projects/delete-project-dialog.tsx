import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import type { DeleteProjectParams } from "@tz-ps-conductor/sdk/generated/model/deleteProjectParams";
import {
	getDeleteProjectMutationKey,
	getGetProjectQueryKey,
	getListProjectsQueryKey,
	useDeleteProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { track } from "#/features/product-tips/track";
import { plural } from "#/lib/format-number";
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
import { Field, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { removeQueriesUnder } from "./remove-queries-under";

interface DeleteProjectDialogProps {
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
	const [typed, setTyped] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const nameId = useId();
	const cascade = networkCount !== undefined && networkCount > 0;

	const close = () => {
		setTyped("");
		onOpenChange(false);
	};

	const leave = async (done: string) => {
		// The listing refreshes before leaving, or the projects page answers the
		// cached one that still holds the project. The project's own queries go only
		// after leaving: a re-render of the still-mounted page would refetch the
		// deleted project and throw to the error state.
		await queryClient.invalidateQueries({
			queryKey: getListProjectsQueryKey(),
		});
		if (current === project) {
			await navigate({ to: "/projects" });
		}
		removeQueriesUnder(queryClient, getGetProjectQueryKey(project)[0]);
		toast.success(done);
	};

	// False when the delete was refused, so the cascade dialog stays open to retry.
	const remove = async (params?: DeleteProjectParams) => {
		// The explorer and the project page each mount this dialog with their own mutation.
		const inFlight = queryClient.isMutating({
			mutationKey: getDeleteProjectMutationKey(),
			predicate: (mutation) =>
				(mutation.state.variables as { project: string } | undefined)
					?.project === project,
		});
		if (inFlight > 0) {
			return true;
		}
		let done = `Deleted ${project}.`;
		try {
			await deleteProject.mutateAsync({ project, params });
			track("project_deleted");
		} catch (error) {
			const problem = readProblem(error);
			if (
				problem === undefined ||
				problemSlug(problem) !== "project-not-found"
			) {
				toastProblem(error, `Could not delete ${project}.`);
				return false;
			}
			done = `${project} was already deleted.`;
		}
		await leave(done);
		return true;
	};

	const confirm = async () => {
		close();
		await remove();
	};

	const confirmCascade = async () => {
		setSubmitting(true);
		try {
			if (await remove({ cascade: true })) {
				close();
			}
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (next) {
					onOpenChange(true);
				} else if (!submitting) {
					close();
				}
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete {project}?</AlertDialogTitle>
					{cascade ? (
						<AlertDialogDescription>
							This deletes {project} and its {plural(networkCount, "network")},
							with all their versions. It cannot be undone.
						</AlertDialogDescription>
					) : (
						<AlertDialogDescription>
							This cannot be undone. The project and its description are
							removed.
							{networkCount === 0 && ` ${project} holds no networks.`}
						</AlertDialogDescription>
					)}
				</AlertDialogHeader>
				{cascade && (
					<Field>
						<FieldLabel htmlFor={nameId}>Type {project} to confirm</FieldLabel>
						<Input
							id={nameId}
							value={typed}
							autoComplete="off"
							spellCheck={false}
							onChange={(event) => setTyped(event.target.value)}
						/>
					</Field>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={cascade && (typed !== project || submitting)}
						onClick={cascade ? confirmCascade : confirm}
					>
						Delete
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
