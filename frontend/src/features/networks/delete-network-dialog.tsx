import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { toast } from "sonner";
import { problemSlug, readProblem } from "#/features/projects/problem";
import { getListAllComponentsQueryKey } from "#/sdk/generated/components/components";
import {
	getDeleteNetworkMutationKey,
	getGetNetworkQueryKey,
	getGetNetworkResultsQueryKey,
	getGetNetworkSeriesIndexQueryKey,
	getGetNetworkSeriesQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	useDeleteNetwork,
} from "#/sdk/generated/networks/networks";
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

export interface DeleteNetworkDialogProps {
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
	for (const queryKey of [
		getGetNetworkQueryKey(project, name),
		getListNetworkVersionsQueryKey(project, name),
		getListAllComponentsQueryKey(project, name),
		getGetNetworkResultsQueryKey(project, name),
		getGetNetworkSeriesQueryKey(project, name),
		getGetNetworkSeriesIndexQueryKey(project, name),
	]) {
		queryClient.removeQueries({ queryKey });
	}
	// A generated key is one URL string, so a type's list and a series item are
	// matched by their prefix.
	const prefixes = [
		`${getListAllComponentsQueryKey(project, name)[0]}/`,
		`${getGetNetworkSeriesQueryKey(project, name)[0]}/`,
	];
	queryClient.removeQueries({
		predicate: ({ queryKey }) =>
			typeof queryKey[0] === "string" &&
			prefixes.some((prefix) => (queryKey[0] as string).startsWith(prefix)),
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
		} catch (error) {
			const problem = readProblem(error);
			if (
				problem === undefined ||
				problemSlug(problem) !== "network-not-found"
			) {
				toast.error(problem?.detail ?? `Could not delete ${name}.`);
				return;
			}
			done = `${name} was already deleted.`;
		}
		// Leave the page before dropping its queries: a re-render of the still-mounted
		// network page would refetch the deleted network and throw to the error state.
		await queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		});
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
