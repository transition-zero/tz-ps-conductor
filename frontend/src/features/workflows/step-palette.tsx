import { useQuery } from "@tanstack/react-query";
import type { WorkflowStepDescription } from "@tz-ps-composer/sdk/generated/model/workflowStepDescription";
import { Button } from "#/ui/components/button";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "#/ui/components/hover-card";
import {
	groupSteps,
	isLabelShared,
	type StepGroup,
	stepLabel,
	stepListQueryOptions,
} from "./step-list";

const CANNOT_BUILD =
	"This server lists the step with a type the editor cannot build a control for.";

export function StepPalette({
	onAdd,
}: {
	onAdd: (step: WorkflowStepDescription) => void;
}) {
	const { data } = useQuery(stepListQueryOptions());
	const steps = data?.items ?? [];
	return (
		<section
			aria-label="Steps"
			className="flex max-h-80 flex-col gap-4 overflow-y-auto pr-1"
		>
			{groupSteps(steps).map((group) => (
				<StepGroupList
					key={group.name}
					group={group}
					steps={steps}
					onAdd={onAdd}
				/>
			))}
		</section>
	);
}

function StepGroupList({
	group,
	steps,
	onAdd,
}: {
	group: StepGroup;
	steps: readonly WorkflowStepDescription[];
	onAdd: (step: WorkflowStepDescription) => void;
}) {
	return (
		<fieldset aria-label={group.name} className="flex flex-col gap-1">
			<p className="font-medium text-muted-foreground text-xs">{group.name}</p>
			{group.steps.map((step) => (
				<StepButton key={step.name} step={step} steps={steps} onAdd={onAdd} />
			))}
		</fieldset>
	);
}

function StepButton({
	step,
	steps,
	onAdd,
}: {
	step: WorkflowStepDescription;
	steps: readonly WorkflowStepDescription[];
	onAdd: (step: WorkflowStepDescription) => void;
}) {
	const button = (
		<Button
			variant="outline"
			size="sm"
			className="justify-start"
			disabled={!step.is_editable}
			onClick={() => onAdd(step)}
		>
			{stepLabel(step)}
			{isLabelShared(step, steps) && (
				<span className="text-muted-foreground text-xs">{step.name}</span>
			)}
		</Button>
	);
	// A disabled button takes no pointer and no focus, so its hover card never opens and
	// its reason must be in words.
	if (!step.is_editable) {
		return (
			<div className="flex flex-col gap-1">
				{button}
				<p className="text-muted-foreground text-xs">{CANNOT_BUILD}</p>
			</div>
		);
	}
	if (step.description === null) {
		return button;
	}
	return (
		<HoverCard>
			<HoverCardTrigger render={button} />
			<HoverCardContent align="start">{step.description}</HoverCardContent>
		</HoverCard>
	);
}
