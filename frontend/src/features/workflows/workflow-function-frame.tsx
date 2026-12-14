import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useContext, useState } from "react";
import { functionOf } from "@/features/workflows/form";
import { findFunction } from "@/features/workflows/functions";
import { buildFunctionColumn } from "@/features/workflows/layout";
import { keyedProblems } from "@/features/workflows/problems";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useFunctionProblems } from "@/features/workflows/use-function-problems";
import { useFunctionWords } from "@/features/workflows/use-function-words";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useDrawnPath } from "@/features/workflows/use-workflow-folds";
import { useWorkflowFunctionSelection } from "@/features/workflows/use-workflow-function-selection";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { moveInTree } from "@/features/workflows/utils";
import { WorkflowBlock } from "@/features/workflows/workflow-block";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import { cn } from "@/lib/utils";
import { ArrowRightIcon, FunctionSquareIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * A function's own frame: its signature, read only, over its steps, which are edited
 * here and are no use, so they show no status or output and offer no run.
 */
export function WorkflowFunctionFrame({ name }: { name: string }) {
	const { t } = useLingui();
	const { form } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const functionWords = useFunctionWords();
	const problems = useFunctionProblems(name);
	const { selected } = useWorkflowFunctionSelection();
	const step = routeApi.useSearch({ select: (search) => search.step });
	const navigate = routeApi.useNavigate();
	const outer = useContext(WorkflowTreeStop);
	const [focused, setFocused] = useState<string>();
	const drawn = useDrawnPath(form);
	const fn = form === null ? undefined : findFunction(form, name);
	if (form === null || fn === undefined) return null;
	const block = buildFunctionColumn(form, name, steps);
	const isInFrame = (path: string | undefined): path is string =>
		path !== undefined && functionOf(form, path.split("/")[0] ?? path) === name;
	const held = [focused, step].find(isInFrame);
	const stop = held === undefined ? block.items[0]?.path : drawn(held);
	const { parameters, result } = functionWords(fn);
	const heading = [
		name,
		...parameters.map((parameter) => `${parameter.name} ${parameter.type}`),
	].join(" ");
	const isRefused = problems.length > 0;
	return (
		<fieldset
			aria-label={t`${heading} → ${result}`}
			aria-invalid={isRefused || undefined}
			data-slot="workflow-function-frame"
			className={cn(
				"mt-3 w-full max-w-5xl min-w-0 rounded-2xl border border-border-strong bg-card/55 ps-1.5 pe-3.5 pb-3",
				selected === name && "border-brand ring-3 ring-brand-soft",
				isRefused && "border-destructive",
			)}
		>
			<div className="flex min-h-7 flex-wrap items-center gap-1.5 py-2 ps-1">
				<WorkflowStepIcon tone="info" icon={FunctionSquareIcon} />
				<b className="text-sm">{name}</b>
				{parameters.map((parameter) => (
					<span
						key={parameter.name}
						className="inline-flex items-center gap-1.5"
					>
						<WorkflowValueChip value={parameter.name} tone="code" />
						<span className="text-xs text-foreground-faint">
							{parameter.type}
						</span>
					</span>
				))}
				<ArrowRightIcon
					aria-hidden
					className="size-3.5 text-foreground-faint"
				/>
				<WorkflowValueChip value={result} />
			</div>
			<WorkflowTreeStop
				value={{ id: stop, move: setFocused, focus: outer.focus }}
			>
				<div
					role="tree"
					aria-label={t`Steps of ${name}`}
					onKeyDown={(event) =>
						moveInTree(
							event,
							() =>
								void navigate({
									search: (prev) => ({
										...prev,
										step: undefined,
										function: undefined,
									}),
									replace: true,
								}),
						)
					}
					className="flex min-w-0 flex-col items-start ps-2"
				>
					<WorkflowBlock block={block} />
				</div>
			</WorkflowTreeStop>
			{isRefused && (
				<ul className="grid gap-0.5 pt-1.5 ps-1 text-xs text-destructive">
					{keyedProblems(problems).map(([key, problem]) => (
						<li key={key}>{problem.message}</li>
					))}
				</ul>
			)}
		</fieldset>
	);
}
