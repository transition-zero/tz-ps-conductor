import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
	getDeleteNetworkMutationKey,
	useDeleteNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { toast } from "sonner";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { invalidateNetworkLists } from "#/features/networks/network-lists";
import { track } from "#/features/product-tips/track";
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
import { isNetworkQuery } from "./network-query";

interface DeleteNetworkDialogProps {
	project: string;
	name: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function removeNetworkQueries(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	queryClient.removeQueries({
		predicate: ({ queryKey }) => isNetworkQuery(queryKey, project, name),
	});
}

export function DeleteNetworkDialog({
	project,
	name,
	open,
	onOpenChange,
}: DeleteNetworkDialogProps) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const { project: currentProject, name: currentNetwork } = useParams({
		strict: false,
	});
	const deleteNetwork = useDeleteNetwork();

	const confirm = async () => {
		onOpenChange(false);
		// Each menu has its own mutation, so ask the client whether any is deleting this network.
		const inFlight = queryClient.isMutating({
			mutationKey: getDeleteNetworkMutationKey(),
			predicate: (mutation) => {
				const variables = mutation.state.variables as
					| { project: string; name: string }
					| undefined;
				return variables?.project === project && variables?.name === name;
			},
		});
		if (inFlight > 0) {
			return;
		}
		let done = `Deleted ${name}.`;
		try {
			await deleteNetwork.mutateAsync({ project, name });
			track("network_deleted");
		} catch (error) {
			const problem = readProblem(error);
			if (
				problem === undefined ||
				problemSlug(problem) !== "network-not-found"
			) {
				toastProblem(error, `Could not delete ${name}.`);
				return;
			}
			done = `${name} was already deleted.`;
		}
		// Leave the page before dropping its queries: a re-render of the still-mounted
		// network page would refetch the deleted network and throw to the error state.
		await invalidateNetworkLists(queryClient, project);
		if (currentProject === project && currentNetwork === name) {
			await navigate({ to: "/projects/$project", params: { project } });
		}
		removeNetworkQueries(queryClient, project, name);
		toast.success(done);
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete {name}?</AlertDialogTitle>
					<AlertDialogDescription>
						This cannot be undone. The network and all its versions are removed.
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
