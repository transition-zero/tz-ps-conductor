import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import { useEffect, useId, useState } from "react";
import {
	findNodeGenerating,
	functionBlock,
	functionOf,
	listNodes,
	listOwners,
} from "@/features/workflows/form";
import {
	findFunction,
	isFunctionName,
	listCalls,
	readFunctions,
	renameFunction,
	setResult,
} from "@/features/workflows/functions";
import {
	keyedProblems,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { findFlowingAt, referenceType } from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useFunctionProblems } from "@/features/workflows/use-function-problems";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFunctionSelection } from "@/features/workflows/use-workflow-function-selection";
import {
	buildReferenceValue,
	formatReference,
	readReference,
} from "@/features/workflows/values";
import { WorkflowFunctionDelete } from "@/features/workflows/workflow-function-delete";
import { WorkflowFunctionParameters } from "@/features/workflows/workflow-function-parameters";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

// The fields of a function the dock marks a refusal on, rather than its heading.
const DOCK_FIELDS: ReadonlySet<string> = new Set(["name", "result"]);

const AS_SELECT =
	"flex h-7.5 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-card px-2.5 text-start text-[0.9375rem]/[1.45] outline-none hover:border-foreground-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25";

function FunctionName({
	fn,
	form,
	problems,
	onRename,
}: {
	fn: WorkflowFunction;
	form: WorkflowForm;
	problems: WorkflowProblem[];
	onRename: (next: string) => void;
}) {
	const { t } = useLingui();
	const { edit, isReadOnly } = useWorkflowEditing();
	const { select } = useWorkflowFunctionSelection();
	const id = useId();
	const refusalId = useId();
	const [refusal, setRefusal] = useState<string>();
	const fields = useForm({ defaultValues: { name: fn.name } });
	useEffect(() => {
		fields.setFieldValue("name", fn.name);
		setRefusal(undefined);
	}, [fields, fn.name]);
	const refusalOf = (next: string) => {
		if (!isFunctionName(next))
			return t`Use lower-case letters, digits and single hyphens, starting with a letter.`;
		if (next === form.name)
			return t`In the generated code, ${next} would name both this function and the workflow.`;
		const input = form.variables.find(
			(variable) => variable.name.replaceAll("_", "-") === next,
		)?.name;
		if (input !== undefined)
			return t`In the generated code, ${next} would name both this function and the input ${input}.`;
		if (
			listNodes(form).some(
				(node) =>
					(node.kind === "loop_until" || node.kind === "for_each") &&
					`${node.id}-pass` === next,
			)
		)
			return t`In the generated code, ${next} already names the pass of a loop.`;
		const generator = findNodeGenerating(form, next.replaceAll("-", "_"));
		if (generator !== undefined)
			return t`In the generated code, ${next} would name both this function and the step ${generator}.`;
		if (readFunctions(form).some((held) => held.name === next))
			return t`Another function is called ${next}.`;
		const holder = readFunctions(form).find((held) =>
			held.parameters.some(
				(parameter) => parameter.name.replaceAll("_", "-") === next,
			),
		)?.name;
		if (holder !== undefined)
			return t`In the generated code, ${next} would name both this function and a parameter of ${holder}.`;
		return undefined;
	};
	const commit = () => {
		const next = fields.state.values.name.trim();
		if (next === fn.name) return setRefusal(undefined);
		const refused = refusalOf(next);
		setRefusal(refused);
		if (refused !== undefined) return;
		onRename(next);
		edit((current) => renameFunction(current, fn.name, next));
		select(next);
	};
	const messages = [
		...(refusal === undefined ? [] : [refusal]),
		...problems.map((problem) => problem.message),
	];
	const isInvalid = messages.length > 0;
	return (
		<div className="grid gap-1.5">
			<Label htmlFor={id}>{t`Name`}</Label>
			<fields.Field name="name">
				{(field) => (
					<Input
						id={id}
						aria-invalid={isInvalid || undefined}
						aria-describedby={isInvalid ? refusalId : undefined}
						disabled={isReadOnly}
						value={field.state.value}
						spellCheck={false}
						className="font-mono"
						onChange={(event) => {
							setRefusal(undefined);
							field.handleChange(event.target.value);
						}}
						onBlur={() => {
							field.handleBlur();
							commit();
						}}
						onKeyDown={(event) => {
							if (event.key !== "Enter" || event.nativeEvent.isComposing)
								return;
							event.preventDefault();
							commit();
						}}
					/>
				)}
			</fields.Field>
			<FieldMessages id={refusalId} messages={messages} />
		</div>
	);
}

function FieldMessages({ id, messages }: { id: string; messages: string[] }) {
	if (messages.length === 0) return null;
	return (
		<div id={id} className="grid gap-1">
			{[...new Set(messages)].map((message) => (
				<p key={message} className="text-xs text-destructive">
					{message}
				</p>
			))}
		</div>
	);
}

/** The Step tab for a function: its signature, what it gives, the calls of it and Delete function. */
export function WorkflowFunctionPane({ name: selected }: { name: string }) {
	const { t } = useLingui();
	const { form, edit, isReadOnly } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	// A rename edits the form before the URL selects the new name, so until it does the
	// pane shows the renamed function, and its fields stay mounted and focused.
	const [renamed, setRenamed] = useState<{ from: string; to: string }>();
	const name =
		form !== null &&
		findFunction(form, selected) === undefined &&
		renamed?.from === selected
			? renamed.to
			: selected;
	const problems = useFunctionProblems(name);
	const resultMessagesId = useId();
	const fieldProblems = (field: string) =>
		problems.filter(
			(problem) => problem.parameter === undefined && problem.field === field,
		);
	const resultMessages = fieldProblems("result").map(
		(problem) => problem.message,
	);
	const fn = form === null ? undefined : findFunction(form, name);
	const isGone = form !== null && fn === undefined;
	const navigate = routeApi.useNavigate();
	useEffect(() => {
		if (isGone)
			void navigate({
				search: (prev) =>
					prev.function === selected ? { ...prev, function: undefined } : prev,
				replace: true,
			});
	}, [isGone, selected, navigate]);
	if (form === null || fn === undefined)
		return (
			<p className="p-4 text-sm text-muted-foreground">{t`Select a step.`}</p>
		);
	const { scope } = findFlowingAt(
		form,
		steps,
		{ block: functionBlock(name), index: fn.steps.length },
		signatures,
	);
	const result = readReference(fn.result);
	const resultStep =
		result?.kind === "output" && result.attributes.length === 0
			? result.step
			: undefined;
	const isNetworkResult =
		resultStep !== undefined &&
		referenceType(result, scope, form.variables)?.kind === "network";
	const resultWords =
		result === undefined
			? undefined
			: isNetworkResult
				? t`the network after ${resultStep}`
				: formatReference(result);
	const uses = listCalls(form, name).map((call) => {
		const holder = functionOf(form, call);
		return [
			...(holder === undefined ? [] : [holder]),
			...listOwners(form, call).reverse(),
			call,
		].join(" › ");
	});
	return (
		<div className="grid gap-4 p-4">
			<div className="grid gap-1">
				<h2 className="flex items-baseline gap-1 text-base font-semibold">
					{t`Function`}
					<span className="font-mono text-sm font-normal text-foreground-faint">
						{name}
					</span>
				</h2>
				{keyedProblems(
					problems.filter(
						(problem) =>
							problem.parameter === undefined &&
							!DOCK_FIELDS.has(problem.field ?? ""),
					),
				).map(([key, problem]) => (
					<p key={key} className="text-xs text-destructive">
						{problem.message}
					</p>
				))}
			</div>
			<FunctionName
				fn={fn}
				form={form}
				problems={fieldProblems("name")}
				onRename={(next) => setRenamed({ from: fn.name, to: next })}
			/>
			<WorkflowFunctionParameters fn={fn} problems={problems} />
			<div className="grid gap-1.5">
				<span className="text-sm leading-none font-medium">{t`Returns`}</span>
				<WorkflowReferenceMenu
					scope={scope}
					label={t`Choose what ${name} gives`}
					invalid={resultMessages.length > 0}
					describedBy={resultMessages.length > 0 ? resultMessagesId : undefined}
					onPick={(picked) =>
						edit((current) =>
							setResult(current, name, buildReferenceValue(picked)),
						)
					}
					className={cn(
						AS_SELECT,
						result === undefined && "text-foreground-faint",
						result !== undefined && !isNetworkResult && "font-mono text-sm",
						isReadOnly && "opacity-50",
					)}
				>
					<span className="truncate">
						{resultWords ?? t`Choose what it gives`}
					</span>
					{!isReadOnly && (
						<ChevronDownIcon
							aria-hidden
							className="size-3.5 shrink-0 text-foreground-faint"
						/>
					)}
				</WorkflowReferenceMenu>
				<FieldMessages id={resultMessagesId} messages={resultMessages} />
			</div>
			{uses.length > 0 && (
				<div className="grid gap-1.5">
					<span className="text-sm leading-none font-medium">{t`Used by`}</span>
					<p className="text-sm">{uses.join(" · ")}</p>
				</div>
			)}
			{!isReadOnly && <WorkflowFunctionDelete name={name} />}
		</div>
	);
}
