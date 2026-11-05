import { useMemo } from "react";
import { FlowGraph } from "#/lib/flow/flow-graph";
import type { WorkflowForm } from "#/sdk/generated/model/workflowForm";
import type { WorkflowRunGraphStepDescriptions } from "#/sdk/generated/model/workflowRunGraphStepDescriptions";
import { buildWorkflowFlow } from "./workflow-flow";

export function WorkflowGraph({
	form,
	descriptions,
}: {
	form: WorkflowForm;
	descriptions: WorkflowRunGraphStepDescriptions;
}) {
	const { items, links } = useMemo(
		() => buildWorkflowFlow(form, descriptions),
		[form, descriptions],
	);
	return (
		<FlowGraph label={`Workflow ${form.name}`} items={items} links={links} />
	);
}
