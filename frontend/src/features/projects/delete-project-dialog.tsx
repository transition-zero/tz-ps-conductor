import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useId, useState } from "react";
import { toast } from "sonner";
import { removeNetworkQueries } from "#/features/networks/delete-network-dialog";
import type { NetworkPage } from "#/sdk/generated/model/networkPage";
import { getListNetworksQueryKey } from "#/sdk/generated/networks/networks";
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
import { Field, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { plural } from "./plural";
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
	const [typed, setTyped] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const nameId = useId();
	const cascade = networkCount !== undefined && networkCount > 0;

	const close = () => {
		setTyped("");
		onOpenChange(false);
	};

	const leave = async () => {
		const networks =
			queryClient.getQueryData<NetworkPage>(getListNetworksQueryKey(project))
				?.items ?? [];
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
		queryClient.removeQueries({ queryKey: getGetProjectQueryKey(project) });
		queryClient.removeQueries({ queryKey: getListNetworksQueryKey(project) });
		for (const network of networks) {
			removeNetworkQueries(queryClient, project, network.name);
		}
		toast.success(`Deleted ${project}.`);
	};

	const refuse = (error: unknown) =>
		toast.error(readProblem(error)?.detail ?? `Could not delete ${project}.`);

	const confirm = async () => {
		close();
		try {
			await deleteProject.mutateAsync({ project });
		} catch (error) {
			refuse(error);
			return;
		}
		await leave();
	};

	const confirmCascade = async () => {
		setSubmitting(true);
		try {
			try {
				await deleteProject.mutateAsync({ project, params: { cascade: true } });
			} catch (error) {
				refuse(error);
				return;
			}
			await leave();
			close();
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
