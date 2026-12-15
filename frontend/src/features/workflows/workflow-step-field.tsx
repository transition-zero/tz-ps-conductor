import { useLingui } from "@lingui/react/macro";
import type { WorkflowCallNode } from "@tz-ps-conductor/sdk/generated/model/workflowCallNode";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { type ReactNode, useId, useState } from "react";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { INPUT_STEMS } from "@/features/workflows/constants";
import {
	readCallInput,
	SAVE_STEP,
	setArgument,
	setVariables,
} from "@/features/workflows/form";
import {
	findPositionalNetwork,
	setCallArgument,
	setCallInput,
} from "@/features/workflows/functions";
import {
	keyedProblems,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { isLoopKeyword, type Scope } from "@/features/workflows/scope";
import { readInputValue, readKeyword } from "@/features/workflows/steps";
import { useControlKind } from "@/features/workflows/use-control-kind";
import { useNamedArguments } from "@/features/workflows/use-named-arguments";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	inputOfNetwork,
	nextInputName,
	workflowExpressionNetwork,
} from "@/features/workflows/utils";
import { controlFor } from "@/features/workflows/value-control";
import {
	buildReferenceValue,
	formatReference,
	formatValue,
	readReference,
} from "@/features/workflows/values";
import { WorkflowJsonField } from "@/features/workflows/workflow-json-field";
import { WorkflowListItems } from "@/features/workflows/workflow-list-items";
import { WorkflowMappingRows } from "@/features/workflows/workflow-mapping-rows";
import { WorkflowNetworkChoice } from "@/features/workflows/workflow-network-choice";
import { WorkflowReferenceChip } from "@/features/workflows/workflow-reference-chip";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import type { WorkflowValueChange } from "@/features/workflows/workflow-value-control";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Link2Icon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Textarea } from "@/ui/textarea";

// A button drawn as the dock's text box, for a value picked from a list.
const AS_INPUT =
	"flex h-7.5 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-card px-2.5 text-start text-[0.9375rem]/[1.45] outline-none hover:border-foreground-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25";

const words = (name: string) => {
	const spaced = name.replaceAll("_", " ");
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

const lowerFirst = (text: string) =>
	text.charAt(0).toLowerCase() + text.slice(1);

const isPlainObject = (
	value: unknown,
): value is Record<string, WorkflowValue> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function WorkflowStepFieldNumber({
	id,
	label,
	type,
	value,
	placeholder,
	describedBy,
	onChange,
}: {
	id: string;
	label: string;
	type: WorkflowStepValueType;
	value: WorkflowValue | undefined;
	placeholder?: string;
	describedBy?: string;
	onChange: (value: WorkflowValue | undefined) => void;
}) {
	const { t } = useLingui();
	const problemId = useId();
	const shown = typeof value === "number" ? String(value) : "";
	const [text, setText] = useState(shown);
	const [problem, setProblem] = useState(false);
	const held = text.trim() === "" ? undefined : Number(text);
	const [seen, setSeen] = useState(value);
	if (seen !== value) {
		setSeen(value);
		if (problem) {
			setProblem(false);
			setText(shown);
		}
	}
	if (!problem && held !== value && shown !== text) setText(shown);
	return (
		<>
			<Input
				id={id}
				aria-label={label}
				aria-invalid={problem || describedBy !== undefined || undefined}
				aria-describedby={
					[problem ? problemId : undefined, describedBy]
						.filter((each) => each !== undefined)
						.join(" ") || undefined
				}
				inputMode={type.kind === "integer" ? "numeric" : "decimal"}
				value={text}
				placeholder={placeholder}
				onChange={(event) => {
					const next = event.target.value;
					setText(next);
					if (next.trim() === "") {
						setProblem(false);
						return onChange(undefined);
					}
					const number = Number(next);
					if (!Number.isFinite(number)) return setProblem(true);
					setProblem(false);
					onChange(type.kind === "integer" ? Math.trunc(number) : number);
				}}
			/>
			{problem && (
				<p id={problemId} className="text-xs text-destructive">
					{t`Enter a number.`}
				</p>
			)}
		</>
	);
}

function WorkflowStepFieldFixed({
	id,
	label,
	type,
	value,
	placeholder,
	scope,
	isNewNetwork = false,
	problem,
	describedBy,
	onChange: change,
}: {
	id: string;
	label: string;
	type: WorkflowStepValueType;
	value: WorkflowValue | undefined;
	placeholder?: string;
	scope: Scope;
	isNewNetwork?: boolean;
	problem?: WorkflowProblem;
	describedBy?: string;
	onChange: WorkflowValueChange;
}): ReactNode {
	const { t } = useLingui();
	const { form } = useWorkflowEditing();
	const [kind, wrote] = useControlKind(type, value);
	const onChange: WorkflowValueChange = (next, alsoChange) => {
		wrote(next);
		change(next, alsoChange);
	};
	const held = (current: WorkflowValue | undefined, fallback?: string) =>
		current === null ? t`none` : current === "" ? '""' : fallback;
	const described = {
		"aria-describedby": describedBy,
		"aria-invalid": describedBy !== undefined || undefined,
	};
	switch (kind) {
		case "text":
			return (
				<Textarea
					id={id}
					aria-label={label}
					{...described}
					rows={1}
					value={typeof value === "string" ? value : ""}
					placeholder={held(value, placeholder)}
					onChange={(event) =>
						onChange(event.target.value === "" ? undefined : event.target.value)
					}
					className="min-h-7.5 resize-none rounded-md bg-card py-1"
				/>
			);
		case "number":
			return (
				<WorkflowStepFieldNumber
					id={id}
					label={label}
					type={type}
					value={value}
					placeholder={held(value, placeholder)}
					describedBy={describedBy}
					onChange={onChange}
				/>
			);
		case "choice":
		case "boolean": {
			const choices =
				type.kind === "boolean"
					? [
							{ key: "yes", label: t`yes`, value: true },
							{ key: "no", label: t`no`, value: false },
						]
					: (type.allowed_values ?? []).map((choice) => ({
							key: choice,
							label: choice,
							value: choice as WorkflowValue,
						}));
			const chosen = choices.find((choice) => choice.value === value);
			return (
				<Select
					value={chosen?.key ?? null}
					items={choices.map((choice) => ({
						value: choice.key,
						label: choice.label,
					}))}
					onValueChange={(key) =>
						onChange(choices.find((choice) => choice.key === key)?.value)
					}
				>
					<SelectTrigger
						id={id}
						aria-label={label}
						{...described}
						className="w-full"
					>
						<SelectValue placeholder={placeholder} />
					</SelectTrigger>
					<SelectContent>
						{choices.map((choice) => (
							<SelectItem key={choice.key} value={choice.key}>
								{choice.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			);
		}
		case "network_ref":
			return (
				<WorkflowNetworkChoice
					id={id}
					label={label}
					scope={scope}
					withInputs={!isNewNetwork}
					onPickInput={(name) => onChange({ $var: name })}
					onNewName={isNewNetwork ? (network) => onChange(network) : undefined}
					onPickNetwork={(network) => {
						const picked = { project: network.project, name: network.name };
						const held = inputOfNetwork(
							(form?.variables ?? []).filter(
								(variable) => !isLoopKeyword(scope, variable.name),
							),
							{
								...picked,
								framework: network.framework,
							},
						);
						if (held !== undefined) return onChange({ $var: held.name });
						const name = nextInputName(
							form?.variables ?? [],
							INPUT_STEMS.network,
						);
						onChange({ $var: name }, (current) =>
							setVariables(current, (variables) => [
								...variables,
								{
									name,
									type: "NetworkRef",
									framework: network.framework,
									default: picked,
								},
							]),
						);
					}}
					className={AS_INPUT}
					invalid={describedBy !== undefined}
					describedBy={describedBy}
				>
					<span
						className={cn(
							"truncate",
							value === undefined && "text-foreground-faint",
						)}
					>
						{value === undefined
							? (placeholder ?? t`Choose a network`)
							: formatValue(value)}
					</span>
				</WorkflowNetworkChoice>
			);
		case "expression": {
			const network =
				form === null ? undefined : workflowExpressionNetwork(form);
			const text =
				value === undefined
					? ""
					: formatValue(value, typeof value !== "string");
			const write = (next: string) => onChange(next === "" ? undefined : next);
			return network === undefined ? (
				<Input
					id={id}
					aria-label={label}
					{...described}
					value={text}
					placeholder={placeholder}
					spellCheck={false}
					className="font-mono"
					onChange={(event) => write(event.target.value)}
				/>
			) : (
				<ExpressionEditor
					network={network}
					mode="derived"
					label={label}
					invalid={describedBy !== undefined}
					describedBy={describedBy}
					value={text}
					onChange={write}
				/>
			);
		}
		case "list":
			return (
				<WorkflowListItems
					label={label}
					describedBy={describedBy}
					items={Array.isArray(value) ? (value as WorkflowValue[]) : []}
					itemType={type.items?.[0]}
					onChange={onChange}
				/>
			);
		case "mapping":
			return (
				<WorkflowMappingRows
					label={label}
					describedBy={describedBy}
					entries={isPlainObject(value) ? value : {}}
					onChange={onChange}
				/>
			);
		case "fields": {
			const held = isPlainObject(value) ? value : {};
			return (
				<div className="grid gap-3 rounded-md border border-border/70 p-3">
					{(type.fields ?? []).map((field) => (
						<WorkflowStepFieldBox
							key={field.name}
							label={words(field.name)}
							control={(fieldId, fieldLabel) => (
								<WorkflowStepFieldFixed
									id={fieldId}
									label={t`${label}, ${lowerFirst(fieldLabel)}`}
									type={field.type}
									value={held[field.name]}
									scope={scope}
									describedBy={describedBy}
									onChange={(next) => {
										const { [field.name]: _, ...rest } = held;
										const fields =
											next === undefined
												? rest
												: { ...rest, [field.name]: next };
										onChange(
											Object.keys(fields).length === 0 ? undefined : fields,
										);
									}}
								/>
							)}
						/>
					))}
				</div>
			);
		}
		case "bound_change":
			return (
				<WorkflowValueControl
					type={type}
					value={value}
					scope={scope}
					label={label}
					isFixed
					problem={problem}
					describedBy={describedBy}
					onChange={onChange}
				/>
			);
		default:
			return (
				<WorkflowJsonField
					id={id}
					label={label}
					describedBy={describedBy}
					value={value}
					onChange={onChange}
				/>
			);
	}
}

export function WorkflowStepFieldProblems({
	id,
	problems,
}: {
	id?: string;
	problems: WorkflowProblem[];
}) {
	return (
		problems.length > 0 && (
			<div id={id} className="grid gap-1">
				{keyedProblems(problems).map(([key, problem]) => (
					<p key={key} className="text-xs text-destructive">
						{problem.message}
					</p>
				))}
			</div>
		)
	);
}

function WorkflowStepFieldBox({
	label,
	control,
	link,
	problems = [],
	drawsLabel = false,
}: {
	label: string;
	control: (id: string, label: string, describedBy?: string) => ReactNode;
	link?: ReactNode;
	problems?: WorkflowProblem[];
	drawsLabel?: boolean;
}) {
	const id = useId();
	const problemId = useId();
	return (
		<div className="grid gap-1.5">
			{!drawsLabel && <Label htmlFor={id}>{label}</Label>}
			<div className="flex items-start gap-1">
				<div className="grid min-w-0 flex-1 gap-1">
					{control(id, label, problems.length === 0 ? undefined : problemId)}
				</div>
				{link}
			</div>
			<WorkflowStepFieldProblems id={problemId} problems={problems} />
		</div>
	);
}

export function WorkflowStepField({
	node,
	parameter,
	isInput,
	scope,
	problems,
}: {
	node: WorkflowStepNode | WorkflowCallNode;
	parameter: WorkflowStepParameter;
	isInput: boolean;
	scope: Scope;
	problems: WorkflowProblem[];
}) {
	const { t } = useLingui();
	const { edit, form, isReadOnly } = useWorkflowEditing();
	const named = useNamedArguments(node);
	const problemId = useId();
	const describedBy = problems.length === 0 ? undefined : problemId;
	const read =
		node.kind === "call"
			? isInput
				? form === null
					? node.input
					: readCallInput(form, node)
				: node.arguments?.[parameter.name]
			: isInput
				? readInputValue(node, parameter)
				: readKeyword(node, parameter.name);
	const functionNetwork =
		read === undefined &&
		node.kind === "step" &&
		isInput &&
		parameter.type.kind === "network" &&
		form !== null
			? findPositionalNetwork(form, node.id)
			: undefined;
	const value =
		functionNetwork === undefined ? read : { $param: functionNetwork };
	const isNewNetwork =
		node.kind === "step" &&
		node.step === SAVE_STEP &&
		parameter.name === "as_new_network";
	const reference = readReference(value);
	const label = words(parameter.name);
	const placeholder =
		parameter.default == null
			? undefined
			: formatValue(
					parameter.default,
					parameter.type.kind === "expression" &&
						typeof parameter.default !== "string",
				);
	const onChange: WorkflowValueChange = (next, alsoChange) =>
		edit((current) => {
			const changed = alsoChange === undefined ? current : alsoChange(current);
			if (node.kind === "call")
				return isInput
					? setCallInput(changed, node.id, next)
					: setCallArgument(changed, node.id, parameter.name, next);
			return setArgument(
				changed,
				node.id,
				parameter.name,
				next,
				isInput && !named.has(parameter.name),
			);
		}, `${node.id}:${parameter.name}`);
	const pick = (next: Parameters<typeof buildReferenceValue>[0]) =>
		onChange(buildReferenceValue(next));
	if (
		!isNewNetwork &&
		(reference !== undefined ||
			(parameter.type.kind === "network" && !isReadOnly))
	)
		return (
			<div className="grid gap-1.5">
				<span className="text-sm leading-none font-medium">
					{reference !== undefined && isInput
						? t`${label} · reads ${formatReference(reference)}`
						: label}
				</span>
				{reference === undefined ? (
					<WorkflowReferenceMenu
						scope={scope}
						wants={parameter.type}
						label={t`Choose what ${lowerFirst(label)} reads`}
						onPick={pick}
						invalid={describedBy !== undefined}
						describedBy={describedBy}
						className={cn(AS_INPUT, "text-foreground-faint")}
					>
						{t`Choose what it reads`}
					</WorkflowReferenceMenu>
				) : (
					<WorkflowReferenceChip
						reference={reference}
						wants={parameter.type}
						scope={scope}
						label={label}
						onPick={pick}
						onClear={
							parameter.type.kind === "network"
								? undefined
								: () => onChange(undefined)
						}
						invalid={describedBy !== undefined}
						describedBy={describedBy}
						className={cn(AS_INPUT, "min-h-7.5 font-mono text-sm")}
					/>
				)}
				<WorkflowStepFieldProblems id={problemId} problems={problems} />
			</div>
		);
	if (isReadOnly)
		return (
			<WorkflowStepFieldBox
				label={label}
				control={(id) => {
					const shown = formatValue(value);
					return shown.includes("\n") ? (
						<Textarea id={id} readOnly value={shown} />
					) : (
						<Input id={id} readOnly value={shown} placeholder={placeholder} />
					);
				}}
			/>
		);
	return (
		<WorkflowStepFieldBox
			label={label}
			problems={problems}
			drawsLabel={
				parameter.type.kind === "expression" &&
				form !== null &&
				workflowExpressionNetwork(form) !== undefined
			}
			control={(id, _, describedBy) => (
				<>
					<WorkflowStepFieldFixed
						id={id}
						label={label}
						problem={problems[0]}
						describedBy={describedBy}
						type={parameter.type}
						value={isNewNetwork && reference !== undefined ? undefined : value}
						placeholder={placeholder}
						scope={scope}
						isNewNetwork={isNewNetwork}
						onChange={onChange}
					/>
					{value !== undefined &&
						["list", "mapping"].includes(controlFor(parameter.type, value)) && (
							<Button
								variant="ghost"
								size="sm"
								className="w-fit"
								aria-label={t`Reset ${label} to default`}
								onClick={() => onChange(undefined)}
							>
								{t`Reset to default`}
							</Button>
						)}
				</>
			)}
			link={
				parameter.type.kind === "expression" ||
				parameter.type.kind === "bound_change" ||
				isNewNetwork ? undefined : (
					<WorkflowReferenceMenu
						scope={scope}
						wants={parameter.type}
						label={t`Read ${lowerFirst(label)} from…`}
						onPick={pick}
						className="grid size-7.5 shrink-0 place-items-center rounded-md text-foreground-faint hover:bg-accent hover:text-foreground"
					>
						<Link2Icon aria-hidden className="size-4" />
					</WorkflowReferenceMenu>
				)
			}
		/>
	);
}
