import { useQuery } from "@tanstack/react-query";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { ReactNode } from "react";
import { plural } from "#/lib/format-number";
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
	"This server lists each of these steps with a type the editor cannot build a control for.";

export function StepPalette({
	onAdd,
	children,
}: {
	onAdd: (step: WorkflowStepDescription) => void;
	// The groups the editor adds after the server's steps, so the panel is one list.
	children?: ReactNode;
}) {
	const { data } = useQuery(stepListQueryOptions());
	const steps = data?.items ?? [];
	return (
		<section aria-label="Steps" className="flex flex-col gap-4">
			{groupSteps(steps.filter((step) => step.is_editable)).map((group) => (
				<StepGroupList
					key={group.name}
					group={group}
					steps={steps}
					onAdd={onAdd}
				/>
			))}
			{children}
			<UnbuildableSteps steps={steps.filter((step) => !step.is_editable)} />
		</section>
	);
}

/** The steps the editor cannot add, folded away: they are of no use to the modeller, and
 * one line of them leaves the room for the steps that are. */
function UnbuildableSteps({
	steps,
}: {
	steps: readonly WorkflowStepDescription[];
}) {
	if (steps.length === 0) {
		return null;
	}
	return (
		<details className="flex flex-col gap-1">
			<summary className="cursor-pointer text-muted-foreground text-xs">
				{plural(steps.length, "step")} this editor cannot add
			</summary>
			<p className="pt-1 text-muted-foreground text-xs">{CANNOT_BUILD}</p>
			<ul className="flex flex-col gap-1 pt-1">
				{steps.map((step) => (
					<li key={step.name} className="text-muted-foreground text-sm">
						{stepLabel(step)}
					</li>
				))}
			</ul>
		</details>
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
			onClick={() => onAdd(step)}
		>
			{stepLabel(step)}
			{isLabelShared(step, steps) && (
				<span className="text-muted-foreground text-xs">{step.name}</span>
			)}
		</Button>
	);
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
