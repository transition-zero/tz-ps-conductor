import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowConditionNode } from "@tz-ps-conductor/sdk/generated/model/workflowConditionNode";
import type { WorkflowForEachNode } from "@tz-ps-conductor/sdk/generated/model/workflowForEachNode";
import type { WorkflowLoopUntilNode } from "@tz-ps-conductor/sdk/generated/model/workflowLoopUntilNode";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { type ReactNode, useId } from "react";
import { FRAME_FIELD_CLASS } from "@/features/workflows/constants";
import {
	type FrameField,
	listFinishedWhen,
	setFinishedWhen,
	setFrameField,
} from "@/features/workflows/form";
import {
	keyedProblems,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import {
	findScope,
	findTestScope,
	isWholeNumber,
	readsGone,
	type Scope,
} from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useFrameWords } from "@/features/workflows/use-frame-words";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFrameEdit } from "@/features/workflows/use-workflow-frame-edit";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";
import { WorkflowConditionControl } from "@/features/workflows/workflow-condition-control";
import { WorkflowFrameLimit } from "@/features/workflows/workflow-frame-limit";
import { WorkflowFrameReference } from "@/features/workflows/workflow-frame-reference";
import { WorkflowNodeId } from "@/features/workflows/workflow-node-id";
import { WorkflowStepFieldProblems } from "@/features/workflows/workflow-step-field";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { Button } from "@/ui/button";
import { Label } from "@/ui/label";

const INTEGER: WorkflowStepValueType = { kind: "integer", is_nullable: false };

const FIELDS: readonly FrameField[] = [
	"max_passes",
	"on_limit",
	"items",
	"start",
	"condition",
];

interface Described {
	describedBy: string | undefined;
	invalid: boolean;
}

function WorkflowFramePaneField({
	label,
	problems = [],
	isGone = false,
	control,
}: {
	label: string;
	problems?: WorkflowProblem[];
	isGone?: boolean;
	control: (described: Described) => ReactNode;
}) {
	const { t } = useLingui();
	const problemId = useId();
	const goneId = useId();
	const describedBy =
		[isGone ? goneId : undefined, problems.length > 0 ? problemId : undefined]
			.filter((each) => each !== undefined)
			.join(" ") || undefined;
	return (
		<div className="grid gap-1.5">
			<Label>{label}</Label>
			{control({ describedBy, invalid: describedBy !== undefined })}
			{isGone && (
				<p id={goneId} className="text-xs text-destructive">
					{t`needs a source`}
				</p>
			)}
			<WorkflowStepFieldProblems id={problemId} problems={problems} />
		</div>
	);
}

/** A loop's, a for each's or an If's values in the Step tab, each edited as its header edits it. */
export function WorkflowFramePane({
	node,
	path,
}: {
	node: WorkflowLoopUntilNode | WorkflowForEachNode | WorkflowConditionNode;
	path: string;
}) {
	const { t, i18n } = useLingui();
	const { form, edit } = useWorkflowEditing();
	const editFrame = useWorkflowFrameEdit();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	const problems = useStepProblems(node.id);
	const actions = useWorkflowNodeActions(path);
	const words = useFrameWords();
	const variables = form?.variables ?? [];
	const scope: Scope = (form &&
		findScope(form, steps, node.id, signatures)) ?? {
		outputs: [],
	};
	const problemsOf = (field: FrameField) =>
		problems.filter((problem) => problem.parameter === field);
	const headed = problems.filter(
		(problem) =>
			problem.parameter === undefined ||
			!(FIELDS as readonly string[]).includes(problem.parameter),
	);
	const setField = (
		field: FrameField,
		value: Parameters<typeof setFrameField>[3],
	) =>
		editFrame(
			(current) => setFrameField(current, node.id, field, value),
			`${node.id}:${field}`,
		);
	let fields: ReactNode;
	if (node.kind === "loop_until") {
		const endScope =
			form === null ? scope : findTestScope(form, steps, node.id, signatures);
		const tests = listFinishedWhen(node);
		const shown = tests.length === 0 ? [undefined] : tests;
		const isNumbered = shown.length > 1;
		// Keyed by ordinal, which an edit keeps, not by body position, which it moves.
		const places = shown.map((_, at) => `test-${at}`);
		fields = (
			<>
				{shown.flatMap((test, index) => {
					const n = i18n.number(index + 1);
					const finished = isNumbered
						? t`Finished when (${n})`
						: t`Finished when`;
					const gives = isNumbered ? t`Gives (${n})` : t`Gives`;
					return [
						<WorkflowFramePaneField
							key={`condition:${places[index]}`}
							label={finished}
							isGone={readsGone(test?.condition, endScope, variables, true)}
							control={({ describedBy }) => (
								<WorkflowConditionControl
									value={test?.condition}
									scope={endScope}
									label={finished}
									isLoopTest
									variant="field"
									describedBy={describedBy}
									onChange={(next) =>
										edit(
											(current) =>
												setFinishedWhen(current, node.id, index, {
													condition: next,
												}),
											`${node.id}:test:${index}:condition`,
										)
									}
								/>
							)}
						/>,
						<WorkflowFramePaneField
							key={`value:${places[index]}`}
							label={gives}
							isGone={readsGone(test?.value, endScope, variables)}
							control={(described) => (
								<WorkflowFrameReference
									{...described}
									value={test?.value}
									wants={endScope.loopInput}
									scope={endScope}
									label={gives}
									className={FRAME_FIELD_CLASS}
									onChange={(next) =>
										editFrame(
											(current) =>
												setFinishedWhen(current, node.id, index, {
													value: next ?? null,
												}),
											`${node.id}:test:${index}:value`,
										)
									}
								/>
							)}
						/>,
					];
				})}
				<WorkflowFramePaneField
					label={t`At most`}
					problems={problemsOf("max_passes")}
					isGone={readsGone(node.max_passes, scope, variables)}
					control={({ describedBy, invalid }) => (
						<span className={FRAME_FIELD_CLASS}>
							<WorkflowValueControl
								type={INTEGER}
								wants={isWholeNumber}
								atLeast={1}
								value={node.max_passes ?? undefined}
								scope={scope}
								label={t`At most`}
								problem={problemsOf("max_passes")[0]}
								invalid={invalid}
								describedBy={describedBy}
								onChange={(next) => setField("max_passes", next)}
							/>
						</span>
					)}
				/>
				<WorkflowFramePaneField
					label={t`At the limit`}
					problems={problemsOf("on_limit")}
					control={(described) => (
						<WorkflowFrameLimit
							{...described}
							value={node.on_limit}
							label={t`At the limit`}
							className={FRAME_FIELD_CLASS}
							onChange={(next) => setField("on_limit", next)}
						/>
					)}
				/>
			</>
		);
	} else if (node.kind === "for_each")
		fields = (
			<>
				<WorkflowFramePaneField
					label={t`Items`}
					problems={problemsOf("items")}
					isGone={readsGone(node.items, scope, variables)}
					control={(described) => (
						<WorkflowFrameReference
							{...described}
							value={node.items ?? undefined}
							wants="items"
							scope={scope}
							label={t`Items`}
							className={FRAME_FIELD_CLASS}
							onChange={(next) => setField("items", next)}
						/>
					)}
				/>
				<WorkflowFramePaneField
					label={t`Starting from`}
					problems={problemsOf("start")}
					isGone={readsGone(node.start, scope, variables)}
					control={(described) => (
						<WorkflowFrameReference
							{...described}
							value={node.start ?? undefined}
							scope={scope}
							label={t`Starting from`}
							placeholder={t`What flows in`}
							clearLabel={t`Use what flows in`}
							className={FRAME_FIELD_CLASS}
							onChange={(next) => setField("start", next)}
						/>
					)}
				/>
			</>
		);
	else
		fields = (
			<WorkflowFramePaneField
				label={t`Condition`}
				problems={problemsOf("condition")}
				isGone={readsGone(node.condition, scope, variables)}
				control={({ describedBy }) => (
					<WorkflowConditionControl
						value={node.condition}
						scope={scope}
						label={t`Condition`}
						isLoopTest={false}
						variant="field"
						invalid={problemsOf("condition").length > 0}
						describedBy={describedBy}
						onChange={(next) =>
							edit(
								(current) => setFrameField(current, node.id, "condition", next),
								`${node.id}:condition`,
							)
						}
					/>
				)}
			/>
		);
	const deletes = {
		loop_until: t`Delete loop`,
		for_each: t`Delete for each`,
		condition: t`Delete If`,
	};
	return (
		<div className="grid gap-4 p-4">
			<WorkflowNodeId id={node.id} label={words.labels[node.kind]} />
			{keyedProblems(headed).map(([key, problem]) => (
				<p key={key} className="text-xs text-destructive">
					{problem.message}
				</p>
			))}
			{fields}
			{!actions.isReadOnly && (
				<Button
					variant="outline"
					className="w-fit text-destructive"
					disabled={!actions.hasCatalog}
					onClick={actions.remove}
				>
					{deletes[node.kind]}
				</Button>
			)}
		</div>
	);
}
