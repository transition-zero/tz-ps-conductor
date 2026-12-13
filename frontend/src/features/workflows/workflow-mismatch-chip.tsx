import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import {
	PROBLEM_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { setArgument } from "@/features/workflows/form";
import { findScope } from "@/features/workflows/scope";
import {
	findInputParameter,
	stepLabel,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useTypeWords } from "@/features/workflows/use-type-words";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { buildReferenceValue } from "@/features/workflows/values";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { cn } from "@/lib/utils";

/** A step that reads by position a value its input does not take: what it reads, and a menu to choose another. */
export function WorkflowMismatchChip({
	node,
	step,
	flowing,
}: {
	node: WorkflowStepNode;
	step: WorkflowStepDescription;
	flowing: WorkflowStepValueType;
}) {
	const { t } = useLingui();
	const typeWords = useTypeWords();
	const { form, edit } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	const input = findInputParameter(step);
	if (input === undefined) return null;
	const scope = (form && findScope(form, steps, node.id, signatures)) ?? {
		outputs: [],
	};
	const label = stepLabel(step);
	const reads = typeWords(flowing);
	const takes = typeWords(input.type);
	return (
		<WorkflowReferenceMenu
			scope={scope}
			wants={input.type}
			label={t`${label} reads ${reads}, and takes ${takes}; choose what it reads`}
			onPick={(reference) =>
				edit((current) =>
					setArgument(
						current,
						node.id,
						input.name,
						buildReferenceValue(reference),
						true,
					),
				)
			}
			className={cn(VALUE_CHIP_CLASS, PROBLEM_CHIP_CLASS)}
		>
			{t`reads ${reads}`}
		</WorkflowReferenceMenu>
	);
}
