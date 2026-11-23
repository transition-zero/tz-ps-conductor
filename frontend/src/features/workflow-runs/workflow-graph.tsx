import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRunGraphStepDescriptions } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraphStepDescriptions";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { useMemo, useState } from "react";
import { FlowGraph } from "#/lib/flow/flow-graph";
import { buildWorkflowFlow } from "./workflow-flow";

export function WorkflowGraph({
	form,
	descriptions,
	nodes,
	openStepKey,
	onOpenStep,
}: {
	form: WorkflowForm;
	descriptions: WorkflowRunGraphStepDescriptions;
	nodes?: WorkflowRunNodes;
	openStepKey?: string;
	onOpenStep?: (stepKey: string) => void;
}) {
	const [selected, setSelected] = useState<Record<string, number>>({});
	const { items, links } = useMemo(() => {
		const onSelect = (loopKey: string, pass: number) =>
			setSelected((current) => ({ ...current, [loopKey]: pass }));
		const statuses = nodes && {
			nodes,
			selected,
			onSelect,
			openStepKey,
			onOpenStep,
		};
		return buildWorkflowFlow(form, descriptions, statuses);
	}, [form, descriptions, nodes, selected, openStepKey, onOpenStep]);
	return (
		<FlowGraph label={`Workflow ${form.name}`} items={items} links={links} />
	);
}
