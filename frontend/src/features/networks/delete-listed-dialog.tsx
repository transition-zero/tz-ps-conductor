import { useQueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { toast } from "sonner";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { settle } from "#/features/series/series-write";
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

/** Confirms deleting `name` from one of the network's lists, which `write` saves. */
export function DeleteListedDialog({
	network,
	name,
	noun,
	write,
	onClose,
}: {
	network: Network;
	name: string | undefined;
	noun: string;
	write: (name: string) => Promise<unknown>;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();

	const confirm = async () => {
		if (name === undefined) {
			return;
		}
		onClose();
		try {
			await write(name);
		} catch (error) {
			const problem = readProblem(error);
			if (
				problem !== undefined &&
				problemSlug(problem) === "precondition-failed"
			) {
				toast.error(`${network.name} changed since you opened it.`, {
					action: {
						label: "Reload",
						onClick: () =>
							void queryClient.invalidateQueries({
								queryKey: getGetNetworkQueryKey(network.project, network.name),
							}),
					},
				});
			} else {
				toastProblem(error, `Could not delete ${name}.`);
			}
			return;
		}
		await settle(queryClient, network);
		toast.success(`Deleted ${noun} ${name}.`);
	};

	return (
		<AlertDialog
			open={name !== undefined}
			onOpenChange={(open) => {
				if (!open) {
					onClose();
				}
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete {name}?</AlertDialogTitle>
					<AlertDialogDescription>
						Saves {network.name} as a new version without this {noun}.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction variant="destructive" onClick={confirm}>
						Delete {noun}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
