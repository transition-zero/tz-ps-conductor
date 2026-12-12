import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { type ReactNode, useId } from "react";
import {
	findNode,
	type IdNode,
	listFinishedWhen,
	removeStep,
} from "@/features/workflows/form";
import {
	keyedProblems,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { findScope } from "@/features/workflows/scope";
import {
	findInputParameter,
	findStep,
	readKeyword,
	stepLabel,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatValue, readReference } from "@/features/workflows/values";
import { WorkflowChangeFields } from "@/features/workflows/workflow-change-fields";
import {
	WorkflowStepField,
	WorkflowStepFieldProblems,
} from "@/features/workflows/workflow-step-field";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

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
	const { t, i18n } = useLingui();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const { edit } = useWorkflowEditing();
	const navigate = routeApi.useNavigate();
	const problems = useStepProblems(selected ?? "");
	const node: IdNode | undefined =
		form === null || selected === undefined
			? undefined
			: findNode(form, selected);
	if (node === undefined)
		return (
			<p className="p-4 text-sm text-muted-foreground">{t`Select a step.`}</p>
		);
	const fieldNames = new Set<string>();
	if (node.kind === "loop_until") {
		fieldNames.add("max_passes");
		fieldNames.add("on_limit");
	} else if (node.kind === "for_each") {
		if (node.start != null) fieldNames.add("start");
		fieldNames.add("items");
	} else if (node.kind === "condition") fieldNames.add("condition");
	else {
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
			<h2 className="flex items-baseline gap-2 text-base font-semibold">
				{label}
				<span className="font-mono text-sm font-normal text-foreground-faint">
					{node.id}
				</span>
			</h2>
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
	if (node.kind !== "step") {
		let fields: ReactNode[];
		if (node.kind === "loop_until") {
			const tests = listFinishedWhen(node);
			const isNumbered = tests.length > 1;
			fields = [
				...tests.flatMap((test, index) => {
					const n = i18n.number(index + 1);
					return [
						field(
							isNumbered ? t`Finished when (${n})` : t`Finished when`,
							test.condition ?? undefined,
						),
						field(isNumbered ? t`Gives (${n})` : t`Gives`, test.value),
					];
				}),
				field(t`At most`, node.max_passes ?? undefined, "max_passes"),
				field(
					t`At the limit`,
					node.on_limit === "stop" ? t`stop` : t`carry on`,
					"on_limit",
				),
			];
		} else if (node.kind === "for_each") {
			fields = [
				...(node.start != null
					? [field(t`Starting from`, node.start, "start")]
					: []),
				field(t`Items`, node.items ?? undefined, "items"),
			];
		} else
			fields = [field(t`Condition`, node.condition ?? undefined, "condition")];
		const labels = {
			loop_until: t`Loop until`,
			for_each: t`For each`,
			condition: t`If`,
		};
		return (
			<div className="grid gap-4 p-4">
				{heading(labels[node.kind])}
				{fields}
			</div>
		);
	}
	const step = findStep(steps, node.step);
	const keywords = node.keywords ?? {};
	const raw = (names: (name: string) => boolean) =>
		Object.entries(keywords)
			.filter(([name]) => names(name))
			.map(([name, value]) => field(name, value));
	const deleteButton = (
		<Button
			variant="outline"
			className="w-fit text-destructive"
			disabled={steps === undefined}
			onClick={() => {
				// A step the catalog lacks may read the previous result, so it is pointed
				// at the deleted step rather than left to read the one before it.
				const readsPrevious = (held: WorkflowStepNode) => {
					const described = findStep(steps, held.step);
					if (described === undefined) return true;
					const first = findInputParameter(described);
					return (
						first !== undefined && readKeyword(held, first.name) === undefined
					);
				};
				let removal: ReturnType<typeof removeStep> | undefined;
				edit((current) => {
					removal = removeStep(current, node.id, readsPrevious);
					return "form" in removal ? removal.form : current;
				});
				if (removal === undefined) return;
				if ("blockedBy" in removal) {
					const { blockedBy } = removal;
					toast.add({
						title: t`${node.id} cannot be deleted: ${blockedBy} after it reads it.`,
						type: "error",
					});
					return;
				}
				void navigate({
					search: (prev) => ({ ...prev, step: undefined }),
					replace: true,
				});
			}}
		>
			{t`Delete step`}
		</Button>
	);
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
	const scope = (form && findScope(form, steps, node.id)) ?? { outputs: [] };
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
					<WorkflowChangeFields
						key={`${node.id}:${parameter.name}`}
						node={node}
						declared={declared}
						scope={scope}
					/>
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
