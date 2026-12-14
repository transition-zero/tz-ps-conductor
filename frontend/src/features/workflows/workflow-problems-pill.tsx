import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { keyedProblems } from "@/features/workflows/problems";
import { useWorkflowFunctionSelection } from "@/features/workflows/use-workflow-function-selection";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";
import { useWorkflowReveal } from "@/features/workflows/use-workflow-reveal";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { CheckIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

// A mark, as the mockup draws it, not a word.
const PROBLEM_MARK = "!";

const PILL_CLASS =
	"flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium";

export function WorkflowProblemsPill() {
	const { t } = useLingui();
	const held = useWorkflowProblemsContext();
	const reveal = useWorkflowReveal();
	const { select: selectFunction } = useWorkflowFunctionSelection();
	const [open, setOpen] = useState(false);
	if (held === null) return null;
	const { problems, check } = held;
	if (check.isChecking && !check.hasFailed)
		return (
			<span
				className={cn(
					PILL_CLASS,
					"bg-muted font-normal text-foreground-secondary",
				)}
			>
				<span
					aria-hidden
					className="size-2 animate-pulse rounded-full bg-warning"
				/>
				{t`Checking…`}
			</span>
		);
	const count = t`${plural(problems.length, {
		one: "# problem",
		other: "# problems",
	})}`;
	const listed = problems.length > 0 && (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				aria-label={count}
				className={cn(
					PILL_CLASS,
					"bg-destructive/10 text-destructive hover:bg-destructive/15",
				)}
			>
				<span aria-hidden>{PROBLEM_MARK}</span>
				{count}
			</PopoverTrigger>
			<PopoverContent
				aria-label={t`Problems`}
				align="end"
				className="w-96 gap-1 p-1.5"
			>
				<ScrollArea className="flex min-h-0 flex-col">
					<ul className="flex flex-col gap-1">
						{keyedProblems(problems).map(([key, problem]) => (
							<li
								key={key}
								className="flex items-start gap-2 rounded-sm px-2 py-1.5 text-sm"
							>
								<span aria-hidden className="font-medium text-destructive">
									{PROBLEM_MARK}
								</span>
								<span className="grow">{problem.message}</span>
								{problem.stepId !== undefined && (
									<Button
										variant="outline"
										size="xs"
										className="shrink-0"
										onClick={() => {
											const { stepId } = problem;
											if (stepId === undefined) return;
											setOpen(false);
											reveal(stepId);
										}}
									>
										{t`Show the step`}
									</Button>
								)}
								{problem.stepId === undefined &&
									problem.functionName !== undefined && (
										<Button
											variant="outline"
											size="xs"
											className="shrink-0"
											onClick={() => {
												const { functionName } = problem;
												if (functionName === undefined) return;
												setOpen(false);
												selectFunction(functionName);
											}}
										>
											{t`Show the function`}
										</Button>
									)}
							</li>
						))}
					</ul>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
	if (check.hasFailed)
		return (
			<span className="flex items-center gap-2 text-sm">
				{listed}
				<span className="text-foreground-secondary">{t`Could not check the workflow.`}</span>
				<Button variant="outline" onClick={check.retry}>
					{t`Try again`}
				</Button>
			</span>
		);
	if (problems.length === 0)
		return (
			<span className={cn(PILL_CLASS, "bg-success/10 text-success")}>
				<CheckIcon aria-hidden className="size-4" />
				{t`No problems`}
			</span>
		);
	return listed;
}
