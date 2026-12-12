import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import { useMemo } from "react";
import { findStepLines } from "@/features/workflows/code-lines";
import type { WorkflowCheckState } from "@/features/workflows/use-workflow-check";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";
import { scrollToNode } from "@/features/workflows/utils";
import { WorkflowPython } from "@/features/workflows/workflow-python";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function WorkflowCodePane({
	check,
	fileName,
	isDraft,
	selectedStep,
}: {
	check: WorkflowCheckState;
	fileName: string;
	isDraft: boolean;
	selectedStep?: string;
}) {
	const { t } = useLingui();
	const navigate = routeApi.useNavigate();
	const { code, refusal } = check;
	const placed = useWorkflowProblemsContext()?.problems.find(
		(problem) => problem.source === "check",
	)?.stepId;
	const marked = useMemo(
		() =>
			code === undefined || selectedStep === undefined
				? undefined
				: findStepLines(code, selectedStep),
		[code, selectedStep],
	);
	const copy = async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			toast.add({ title: t`Copied.`, type: "success" });
		} catch {
			toast.add({ title: t`Could not copy the code.`, type: "error" });
		}
	};
	if (check.hasFailed && refusal == null && !check.isStoredCode)
		return (
			<div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
				<p className="font-medium">{t`Could not write the code. Try again.`}</p>
				<Button variant="outline" onClick={check.retry}>
					{t`Try again`}
				</Button>
			</div>
		);
	return (
		<div className="flex h-full min-h-0 flex-col gap-3 py-3">
			<div className="flex shrink-0 items-center gap-2 px-4 text-xs text-foreground-faint">
				<span
					className="min-w-0 truncate font-mono text-foreground"
					title={fileName}
				>
					{fileName}
				</span>
				{isDraft && check.isCodeCurrent && refusal == null && (
					<span>{t`· the draft as it stands`}</span>
				)}
				<span className="grow" />
				<span>{t`Read only`}</span>
				{code !== undefined && (
					<Button variant="ghost" size="xs" onClick={() => void copy(code)}>
						{t`Copy`}
					</Button>
				)}
			</div>
			{refusal != null && (
				<div className="mx-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border">
					<div className="flex shrink-0 items-start gap-3 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
						<ScrollArea className="max-h-24 min-w-0 grow">
							<span className="block wrap-anywhere">{refusal.message}</span>
						</ScrollArea>
						{placed !== undefined && (
							<Button
								variant="outline"
								size="sm"
								className="shrink-0 self-start"
								onClick={() =>
									void navigate({
										search: (prev) => ({
											...prev,
											step: placed,
										}),
										replace: true,
									}).then(() => scrollToNode(placed))
								}
							>
								{t`Show the step`}
							</Button>
						)}
					</div>
					{code !== undefined && (
						<>
							<WorkflowPython
								code={code}
								marked={marked}
								className={cn("py-2", !check.isStoredCode && "opacity-60")}
							/>
							<p className="shrink-0 px-3 py-2 text-xs text-foreground-secondary">
								{check.isStoredCode
									? t`The code as saved.`
									: t`Out of date: the code from before the last change.`}
							</p>
						</>
					)}
				</div>
			)}
			{refusal == null &&
				(code === undefined ? (
					<div className="grid gap-3 px-4 py-2">
						<Skeleton className="h-3 w-3/5" />
						<Skeleton className="h-3 w-4/5" />
						<Skeleton className="h-3 w-1/2" />
					</div>
				) : (
					<WorkflowPython code={code} marked={marked} />
				))}
		</div>
	);
}
