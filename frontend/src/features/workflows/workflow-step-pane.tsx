import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useId } from "react";
import type { IdNode } from "@/features/workflows/form";
import {
	keyedProblems,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { findPathNode } from "@/features/workflows/run-keys";
import { findScope } from "@/features/workflows/scope";
import {
	findInputParameter,
	findStep,
	stepLabel,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowNodeActions } from "@/features/workflows/use-workflow-node-actions";
import { formatValue, readReference } from "@/features/workflows/values";
import { WorkflowChangeFields } from "@/features/workflows/workflow-change-fields";
import { WorkflowFramePane } from "@/features/workflows/workflow-frame-pane";
import { WorkflowNodeId } from "@/features/workflows/workflow-node-id";
import {
	WorkflowStepField,
	WorkflowStepFieldProblems,
} from "@/features/workflows/workflow-step-field";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Textarea } from "@/ui/textarea";

function Field({
	label,
	value,
	placeholder,
	isCode,
	problems,
}: {
	label: string;
	value: string;
	placeholder?: string;
	isCode?: boolean;
	problems: WorkflowProblem[];
}) {
	const id = useId();
	const problemId = useId();
	const described = {
		"aria-describedby": problems.length === 0 ? undefined : problemId,
		"aria-invalid": problems.length > 0 || undefined,
	};
	return (
		<div className="grid gap-1.5">
			<Label htmlFor={id}>{label}</Label>
			{value.includes("\n") ? (
				<Textarea
					id={id}
					readOnly
					value={value}
					{...described}
					className={isCode ? "font-mono" : undefined}
				/>
			) : (
				<Input
					id={id}
					readOnly
					value={value}
					placeholder={placeholder}
					{...described}
					className={isCode ? "font-mono" : undefined}
				/>
			)}
			<WorkflowStepFieldProblems id={problemId} problems={problems} />
		</div>
	);
}

const isCode = (value: unknown) => readReference(value) !== undefined;

export function WorkflowStepPane({
	form,
	selected,
}: {
	form: WorkflowForm | null;
	selected: string | undefined;
}) {
	const { t } = useLingui();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	const node: IdNode | undefined =
		form === null || selected === undefined
			? undefined
			: findPathNode(form, selected);
	const problems = useStepProblems(node?.id ?? "");
	const actions = useWorkflowNodeActions(selected ?? "");
	if (node === undefined)
		return (
			<p className="p-4 text-sm text-muted-foreground">{t`Select a step.`}</p>
		);
	if (node.kind !== "step" && node.kind !== "call")
		return <WorkflowFramePane node={node} path={selected ?? node.id} />;
	const deleteButton = !actions.isReadOnly && (
		<Button
			variant="outline"
			className="w-fit text-destructive"
			disabled={!actions.hasCatalog}
			onClick={actions.remove}
		>
			{t`Delete step`}
		</Button>
	);
	if (node.kind === "call")
		return (
			<div className="grid gap-4 p-4">
				<WorkflowNodeId key={node.id} id={node.id} label={node.function} />
				{keyedProblems(
					problems.filter((problem) => problem.parameter === undefined),
				).map(([key, problem]) => (
					<p key={key} className="text-xs text-destructive">
						{problem.message}
					</p>
				))}
				{node.input !== undefined && (
					<Field
						label={t`Input`}
						value={formatValue(node.input)}
						isCode={isCode(node.input)}
						problems={[]}
					/>
				)}
				{Object.entries(node.arguments ?? {}).map(([name, value]) => (
					<Field
						key={name}
						label={name}
						value={formatValue(value)}
						isCode={isCode(value)}
						problems={problems.filter((problem) => problem.parameter === name)}
					/>
				))}
				{deleteButton}
			</div>
		);
	const fieldNames = new Set<string>();
	{
		const shownStep = findStep(steps, node.step);
		for (const parameter of shownStep?.parameters ?? [])
			if (parameter.type.kind !== "attribute_changes")
				fieldNames.add(parameter.name);
		if (
			shownStep?.parameters.some(
				(each) => each.type.kind === "attribute_changes",
			)
		)
			for (const name of Object.keys(node.keywords ?? {})) fieldNames.add(name);
	}
	const headed = problems.filter(
		(problem) =>
			problem.parameter === undefined || !fieldNames.has(problem.parameter),
	);
	const heading = (label: string) => (
		<>
			<WorkflowNodeId key={node.id} id={node.id} label={label} />
			{keyedProblems(headed).map(([key, problem]) => (
				<p key={key} className="text-xs text-destructive">
					{problem.message}
				</p>
			))}
		</>
	);
	const field = (
		label: string,
		value: WorkflowValue | undefined,
		parameter?: string,
	) => (
		<Field
			key={label}
			label={label}
			value={formatValue(value)}
			isCode={isCode(value)}
			problems={
				parameter === undefined
					? []
					: problems.filter((problem) => problem.parameter === parameter)
			}
		/>
	);
	const step = findStep(steps, node.step);
	const keywords = node.keywords ?? {};
	const raw = (names: (name: string) => boolean) =>
		Object.entries(keywords)
			.filter(([name]) => names(name))
			.map(([name, value]) => field(name, value));
	if (step === undefined)
		return (
			<div className="grid gap-4 p-4">
				{heading(node.step)}
				{node.input !== undefined && field(t`Input`, node.input)}
				{raw(() => true)}
				{deleteButton}
			</div>
		);
	const input = findInputParameter(step);
	const declared = new Set(step.parameters.map((parameter) => parameter.name));
	const takesChanges = step.parameters.some(
		(parameter) => parameter.type.kind === "attribute_changes",
	);
	const scope = (form && findScope(form, steps, node.id, signatures)) ?? {
		outputs: [],
	};
	return (
		<div className="grid gap-4 p-4">
			<div className="grid gap-1">
				{heading(stepLabel(step))}
				<span className="font-mono text-xs text-foreground-secondary">
					{node.step}
				</span>
			</div>
			{step.description !== null && (
				<p className="text-sm text-foreground-secondary">{step.description}</p>
			)}
			{step.parameters.map((parameter) =>
				parameter.type.kind === "attribute_changes" ? (
					actions.isReadOnly ? (
						raw((name) => !declared.has(name))
					) : (
						<WorkflowChangeFields
							key={`${node.id}:${parameter.name}`}
							node={node}
							declared={declared}
							scope={scope}
						/>
					)
				) : (
					<WorkflowStepField
						key={`${node.id}:${parameter.name}`}
						node={node}
						parameter={parameter}
						isInput={parameter === input}
						scope={scope}
						problems={problems.filter(
							(problem) => problem.parameter === parameter.name,
						)}
					/>
				),
			)}
			{!takesChanges && raw((name) => !declared.has(name))}
			{deleteButton}
		</div>
	);
}
