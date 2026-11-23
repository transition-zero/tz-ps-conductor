import { StopIcon } from "@phosphor-icons/react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import {
	getGetRunQueryKey,
	getListRunsQueryKey,
	useCancelRun,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import {
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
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
import { Button } from "#/ui/components/button";

// The network page toasts a run that lands under the same id, so a cancel seen there
// shows one toast, not two.
export function runToastId(runId: string): string {
	return `run-${runId}`;
}

export function CancelRunButton({ run }: { run: Run }) {
	return (
		<CancelRunDialog
			run={run}
			trigger={(open, isPending) => (
				<Button
					variant="destructive"
					size="lg"
					disabled={isPending}
					onClick={open}
				>
					<StopIcon weight="fill" />
					Cancel run…
				</Button>
			)}
		/>
	);
}

export function CancelRunIconButton({
	run,
	label,
	className,
}: {
	run: Run;
	label: string;
	className?: string;
}) {
	return (
		<CancelRunDialog
			run={run}
			trigger={(open, isPending) => (
				<Button
					variant="destructive"
					size="icon-xs"
					className={className}
					aria-label={label}
					title="Cancel run…"
					disabled={isPending}
					onClick={open}
				>
					<StopIcon weight="fill" className="size-3" />
				</Button>
			)}
		/>
	);
}

function CancelRunDialog({
	run,
	trigger,
}: {
	run: Run;
	trigger: (open: () => void, isPending: boolean) => ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const cancel = useCancelRunAndRefresh();
	return (
		<>
			{trigger(() => setOpen(true), cancel.isPending)}
			<AlertDialog open={open} onOpenChange={setOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Cancel this run?</AlertDialogTitle>
						<AlertDialogDescription>
							The solve stops, and the run writes no results.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep running</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								setOpen(false);
								cancel.mutate({ id: run.id });
							}}
						>
							Cancel run
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

const REFUSAL: Record<string, string> = {
	"run-finished": "The run had finished, so it was not cancelled.",
	"run-writing-results":
		"The run is writing its results, so it was not cancelled.",
};

// The callbacks sit on the mutation, not on mutate(), because the button that started
// it unmounts as soon as the run reads cancelled.
function useCancelRunAndRefresh() {
	const queryClient = useQueryClient();
	return useCancelRun({
		mutation: {
			onSuccess: (cancelled) => {
				queryClient.setQueryData(getGetRunQueryKey(cancelled.id), cancelled);
				void queryClient.invalidateQueries({
					queryKey: getListRunsQueryKey(),
				});
				toast("Run cancelled.", { id: runToastId(cancelled.id) });
			},
			onError: (error, { id }) => {
				void readRunAgain(queryClient, id);
				const problem = readProblem(error);
				const refusal =
					problem === undefined ? undefined : REFUSAL[problemSlug(problem)];
				if (refusal !== undefined) {
					toast.error(refusal, { id: runToastId(id) });
				} else {
					toastProblem(error, "Could not cancel the run.");
				}
			},
		},
	});
}

function readRunAgain(queryClient: QueryClient, id: string): Promise<unknown> {
	return Promise.all([
		queryClient.invalidateQueries({ queryKey: getGetRunQueryKey(id) }),
		queryClient.invalidateQueries({ queryKey: getListRunsQueryKey() }),
	]);
}
