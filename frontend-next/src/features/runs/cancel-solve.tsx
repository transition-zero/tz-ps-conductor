import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getListRunsQueryKey,
	useCancelRun,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useRef } from "react";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { toast } from "@/ui/toast";

export function CancelSolve({
	open,
	onOpenChange,
	run,
	project,
	name,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	run: Run;
	project: string;
	name: string;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const keep = useRef<HTMLButtonElement>(null);
	const versionId = run.network?.version_id ?? "";
	const version = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId),
		enabled: open && versionId !== "",
	});
	const refusals: Record<string, string> = {
		"/problems/run-finished": t`The solve had finished, so it was not cancelled.`,
		"/problems/run-writing-results": t`The solve is writing its results, so it was not cancelled.`,
	};
	const cancel = useCancelRun({
		mutation: {
			onSuccess: () => toast.add({ title: t`Solve cancelled.` }),
			onError: (error) => {
				const problem = problemOf(error);
				toast.add({
					title:
						refusals[problem?.type ?? ""] ??
						problem?.detail ??
						t`Could not cancel the solve. Try again.`,
					type: "error",
				});
			},
			onSettled: () =>
				queryClient.invalidateQueries({ queryKey: getListRunsQueryKey() }),
		},
	});
	const number = version.data?.version_number;

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !cancel.isPending) onOpenChange(next);
			}}
		>
			<DialogContent initialFocus={keep}>
				<DialogHeader>
					<DialogTitle>{t`Cancel solve`}</DialogTitle>
				</DialogHeader>
				<div className="flex items-center justify-between gap-4 rounded-md bg-muted px-4 py-3">
					<span className="min-w-0 truncate">
						{number === undefined ? (
							name
						) : (
							<>
								{name}{" "}
								<span className="text-muted-foreground">
									· {t`v${i18n.number(number)}`}
								</span>
							</>
						)}
					</span>
					<span className="shrink-0 text-foreground-secondary">
						<RunStatusLabel run={run} />
					</span>
				</div>
				<DialogFooter>
					<Button
						variant="destructive"
						className="me-auto"
						disabled={cancel.isPending}
						onClick={() =>
							cancel.mutate(
								{ id: run.id },
								{ onSettled: () => onOpenChange(false) },
							)
						}
					>
						{t`Cancel solve`}
					</Button>
					<Button
						ref={keep}
						disabled={cancel.isPending}
						onClick={() => onOpenChange(false)}
					>
						{t`Keep solving`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
