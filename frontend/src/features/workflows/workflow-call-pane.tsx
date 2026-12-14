import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { findFunction } from "@/features/workflows/functions";
import { keyedProblems } from "@/features/workflows/problems";
import { findPathNode } from "@/features/workflows/run-keys";
import { describeSignature, findScope } from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useCallSignatureWords } from "@/features/workflows/use-call-signature-words";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFunctionSelection } from "@/features/workflows/use-workflow-function-selection";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";
import { WorkflowNodeId } from "@/features/workflows/workflow-node-id";
import { WorkflowStepField } from "@/features/workflows/workflow-step-field";
import { Button } from "@/ui/button";

/** The Step tab for a call: its function's signature, a field for each parameter, and a way to the function. */
export function WorkflowCallPane({ path }: { path: string }) {
	const { t } = useLingui();
	const { form } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	const callWords = useCallSignatureWords();
	const actions = useWorkflowNodeActions(path);
	const { select } = useWorkflowFunctionSelection();
	const node = form === null ? undefined : findPathNode(form, path);
	const problems = useStepProblems(node?.id ?? "");
	if (form === null || node?.kind !== "call") return null;
	const fn = findFunction(form, node.function);
	const parameters =
		describeSignature(form, node.function, signatures)?.parameters ?? [];
	const names = new Set(parameters.map((parameter) => parameter.name));
	const scope = findScope(form, steps, node.id, signatures) ?? { outputs: [] };
	return (
		<div className="grid gap-4 p-4">
			<div className="grid gap-1">
				<WorkflowNodeId key={node.id} id={node.id} label={node.function} />
				{keyedProblems(
					problems.filter(
						(problem) =>
							problem.parameter === undefined || !names.has(problem.parameter),
					),
				).map(([key, problem]) => (
					<p key={key} className="text-xs text-destructive">
						{problem.message}
					</p>
				))}
				<span className="text-xs text-foreground-secondary">
					{callWords(fn)}
				</span>
			</div>
			{parameters.map((parameter, index) => (
				<WorkflowStepField
					key={`${node.id}:${parameter.name}`}
					node={node}
					parameter={parameter}
					isInput={
						index === 0 &&
						!parameter.is_keyword_only &&
						parameter.type.kind === "network"
					}
					scope={scope}
					problems={problems.filter(
						(problem) => problem.parameter === parameter.name,
					)}
				/>
			))}
			<div className="flex flex-wrap gap-2">
				{fn !== undefined && (
					<Button
						variant="outline"
						className="w-fit"
						onClick={() => select(fn.name)}
					>
						{actions.isReadOnly ? t`View function` : t`Edit function`}
					</Button>
				)}
				{!actions.isReadOnly && (
					<Button
						variant="outline"
						className="w-fit text-destructive"
						disabled={!actions.hasCatalog}
						onClick={actions.remove}
					>
						{t`Delete step`}
					</Button>
				)}
			</div>
		</div>
	);
}
