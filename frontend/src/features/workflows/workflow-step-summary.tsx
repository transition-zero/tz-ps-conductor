import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import {
	FRAME_ICONS,
	STEP_ICONS,
	STEP_TONE_TEXT_CLASSES,
} from "@/features/workflows/constants";
import {
	findInputParameter,
	type PickerEntry,
	stepLabel,
} from "@/features/workflows/steps";
import { useFrameWords } from "@/features/workflows/use-frame-words";
import { useTypeWords } from "@/features/workflows/use-type-words";
import { stepTone } from "@/features/workflows/utils";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import { Badge } from "@/ui/badge";
import { BoxIcon } from "@/ui/icons";

/** What the step picker's highlighted entry is: a frame's sentence, or a step's description and values. */
export function WorkflowStepSummary({ entry }: { entry: PickerEntry }) {
	const words = useFrameWords();
	if (entry.kind === "step")
		return <WorkflowStepSummaryStep step={entry.step} />;
	return (
		<div className="grid content-start gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<WorkflowStepIcon tone="node" icon={FRAME_ICONS[entry.frame]} />
				<b className="text-sm">{words.labels[entry.frame]}</b>
			</div>
			<p className="text-sm text-foreground-secondary">
				{words.descriptions[entry.frame]}
			</p>
		</div>
	);
}

function WorkflowStepSummaryStep({ step }: { step: WorkflowStepDescription }) {
	const { t } = useLingui();
	const typeWords = useTypeWords();
	const tone = stepTone(step.name, step.group);
	const input = findInputParameter(step);
	const { package: pkg, version } = step;
	const row = "flex gap-3 *:first:w-24 *:first:shrink-0";
	return (
		<div className="grid content-start gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<WorkflowStepIcon
					tone={tone}
					icon={STEP_ICONS.get(step.name) ?? BoxIcon}
				/>
				<b className="text-sm">{stepLabel(step)}</b>
				<Badge variant="secondary">{t`${pkg} · v${version}`}</Badge>
			</div>
			{step.description !== null && (
				<p className="text-sm text-foreground-secondary">{step.description}</p>
			)}
			<dl className="grid gap-1.5 text-sm">
				{input !== undefined && (
					<div className={row}>
						<dt className="text-foreground-secondary">{t`Takes`}</dt>
						<dd>{typeWords(input.type)}</dd>
					</div>
				)}
				<div className={row}>
					<dt className="text-foreground-secondary">{t`Gives`}</dt>
					<dd className={STEP_TONE_TEXT_CLASSES[tone]}>
						{typeWords(step.output)}
					</dd>
				</div>
				{step.parameters
					.filter((parameter) => parameter !== input)
					.map((parameter) => {
						const words = typeWords(parameter.type);
						return (
							<div key={parameter.name} className={row}>
								<dt className="truncate font-mono text-xs leading-5 text-foreground-secondary">
									{parameter.name}
								</dt>
								<dd>{parameter.is_required ? words : t`${words}, optional`}</dd>
							</div>
						);
					})}
			</dl>
		</div>
	);
}
