import { useLingui } from "@lingui/react/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useState } from "react";
import {
	CHANGE_OPERATIONS,
	EMPTY_VALUE_CHIP_CLASS,
	INPUT_STEMS,
	PROBLEM_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { setVariables } from "@/features/workflows/form";
import type { WorkflowProblem } from "@/features/workflows/problems";
import {
	isLoopKeyword,
	readsNumberIn,
	type Scope,
	type Wants,
} from "@/features/workflows/scope";
import { useChangeWords } from "@/features/workflows/use-change-words";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	inputOfNetwork,
	nextInputName,
	workflowExpressionNetwork,
} from "@/features/workflows/utils";
import { controlFor } from "@/features/workflows/value-control";
import {
	buildReferenceValue,
	formatValue,
	operandFor,
	readChangeOf,
	readReference,
	readScalar,
} from "@/features/workflows/values";
import { WorkflowExpressionValue } from "@/features/workflows/workflow-expression-value";
import { WorkflowNetworkChoice } from "@/features/workflows/workflow-network-choice";
import { WorkflowReferenceChip } from "@/features/workflows/workflow-reference-chip";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import {
	WorkflowValuePopover,
	type WorkflowValueReading,
} from "@/features/workflows/workflow-value-popover";
import { cn } from "@/lib/utils";
import { Link2Icon } from "@/ui/icons";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

export type WorkflowValueChange = (
	value: WorkflowValue | undefined,
	// Another change of the form, made in the same undo step.
	alsoChange?: (form: WorkflowForm) => WorkflowForm,
) => void;

export interface WorkflowValueControlProps {
	type: WorkflowStepValueType;
	value: WorkflowValue | undefined;
	onChange: WorkflowValueChange;
	scope: Scope;
	label: string;
	placeholder?: string;
	// A value that may read nothing, as an input's default.
	isFixed?: boolean;
	// A project's network picked for a step becomes a network input, which a run pins.
	pinsNetwork?: boolean;
	tone?: "plain" | "code";
	// Text that reads as a number or `true`/`false` when it is one, as a set's amount does;
	// such a value may also read any scalar: a boolean, number, text or none.
	isScalar?: boolean;
	// A scalar a comparison orders, which the server takes only as a number or a text.
	isOrdered?: boolean;
	// An add's or scale's amount, or a bound's: the server reads it only as an int or a
	// float, so no boolean fits it and it may not be left empty.
	isOperand?: boolean;
	// A network the project does not hold yet, named by typing its name.
	isNewNetwork?: boolean;
	// A problem placed on this value, which marks its chip.
	problem?: WorkflowProblem;
	// Marks the chip as a problem does, for a problem shown elsewhere, such as a read that
	// is gone.
	invalid?: boolean;
	describedBy?: string;
	// A loop's finished-when test, the only value that may read the pass number.
	isLoopTest?: boolean;
	// The least whole number a written integer may be.
	atLeast?: number;
	// What a read must be, where it is not `type`, as a comparison's side must compare with
	// the other; a read that is not is offered only as one that does not fit, and cannot be
	// picked.
	wants?: Wants;
	// A value that may only read, never be written as it is.
	readsOnly?: boolean;
}

const NUMBER: WorkflowStepValueType = { kind: "number", is_nullable: false };

const lowerFirst = (text: string) =>
	text.charAt(0).toLowerCase() + text.slice(1);

export function WorkflowValueControl(props: WorkflowValueControlProps) {
	const { t } = useLingui();
	const { type, value, onChange, scope, label, isFixed = false } = props;
	const [isEnteringFixed, setIsEnteringFixed] = useState(false);
	const { isReadOnly } = useWorkflowEditing();
	const wants =
		props.wants ??
		(props.isScalar ? "scalar" : props.isOperand ? "operand" : type);
	const reference = readReference(value);
	const kind = props.readsOnly ? "reference" : controlFor(type, value);
	const hasFixedControl = type.kind !== "network" && !props.readsOnly;
	const invalid = props.problem !== undefined || props.invalid === true;
	if (isReadOnly && isEnteringFixed) setIsEnteringFixed(false);
	if (isReadOnly)
		return reference === undefined ? (
			<WorkflowValueChip
				value={value}
				fallback={props.placeholder}
				tone={type.kind === "expression" ? "code" : props.tone}
			/>
		) : (
			<WorkflowReferenceChip
				reference={reference}
				wants={wants}
				scope={scope}
				label={label}
				invalid={invalid}
				isLoopTest={props.isLoopTest}
				onPick={() => {}}
			/>
		);
	if (props.isNewNetwork)
		return (
			<WorkflowFixedControl
				{...props}
				value={reference === undefined ? value : undefined}
			/>
		);
	if (reference !== undefined && props.isOperand && isEnteringFixed)
		return (
			<WorkflowFixedControl
				{...props}
				value={undefined}
				startsOpen
				onDismiss={() => setIsEnteringFixed(false)}
				onChange={(next, alsoChange) => {
					setIsEnteringFixed(false);
					onChange(next, alsoChange);
				}}
			/>
		);
	if (reference !== undefined)
		return (
			<WorkflowReferenceChip
				reference={reference}
				wants={wants}
				scope={scope}
				label={label}
				invalid={invalid}
				describedBy={props.describedBy}
				isLoopTest={props.isLoopTest}
				onPick={(next) => onChange(buildReferenceValue(next))}
				onClear={
					!hasFixedControl
						? undefined
						: props.isOperand
							? () => setIsEnteringFixed(true)
							: () => onChange(undefined)
				}
			/>
		);
	if (kind === "reference")
		return (
			<WorkflowReferenceMenu
				scope={scope}
				wants={wants}
				label={t`Choose what ${lowerFirst(label)} reads`}
				onPick={(next) => onChange(buildReferenceValue(next))}
				invalid={invalid}
				describedBy={props.describedBy}
				isLoopTest={props.isLoopTest}
				className={cn(
					VALUE_CHIP_CLASS,
					value === undefined && EMPTY_VALUE_CHIP_CLASS,
					invalid && PROBLEM_CHIP_CLASS,
				)}
			>
				{value === undefined
					? (props.placeholder ?? t`choose`)
					: formatValue(value)}
			</WorkflowReferenceMenu>
		);
	const fixed = <WorkflowFixedControl {...props} />;
	// A bound's amount carries its own reference menu.
	if (isFixed || type.kind === "expression" || type.kind === "bound_change")
		return fixed;
	return (
		<span className="group/value inline-flex items-center">
			{fixed}
			<WorkflowReferenceMenu
				scope={scope}
				wants={wants}
				label={t`Read ${lowerFirst(label)} from…`}
				onPick={(next) => onChange(buildReferenceValue(next))}
				isLoopTest={props.isLoopTest}
				className="grid h-4 w-0 place-items-center overflow-hidden rounded-sm text-foreground-faint opacity-0 transition-all duration-150 group-focus-within/value:ms-0.5 group-focus-within/value:w-4 group-focus-within/value:opacity-100 group-hover/value:ms-0.5 group-hover/value:w-4 group-hover/value:opacity-100 hover:text-foreground focus-visible:w-4 focus-visible:opacity-100 aria-expanded:w-4 aria-expanded:opacity-100 motion-reduce:transition-none"
			>
				<Link2Icon aria-hidden className="size-3" />
			</WorkflowReferenceMenu>
		</span>
	);
}

function WorkflowFixedControl({
	type,
	value,
	onChange,
	scope,
	label,
	placeholder,
	pinsNetwork = false,
	tone = "plain",
	isScalar = false,
	isOrdered = false,
	isOperand = false,
	isNewNetwork = false,
	problem,
	invalid: isInvalid = false,
	describedBy,
	atLeast,
	startsOpen = false,
	onDismiss,
}: WorkflowValueControlProps & {
	startsOpen?: boolean;
	onDismiss?: () => void;
}) {
	const { t, i18n } = useLingui();
	const { form } = useWorkflowEditing();
	const words = useChangeWords();
	const isEmpty = value === undefined;
	const invalid = problem !== undefined || isInvalid;
	const chip = cn(
		VALUE_CHIP_CLASS,
		tone === "code" && "font-mono",
		isEmpty && EMPTY_VALUE_CHIP_CLASS,
		invalid && PROBLEM_CHIP_CLASS,
	);
	const shown = isEmpty ? (placeholder ?? t`no value`) : formatValue(value);
	const readNumber = (text: string): WorkflowValueReading<number> => {
		const number = Number(text);
		if (text.trim() === "")
			return isOperand
				? { ok: false, problem: t`Enter a number.` }
				: { ok: true, value: undefined };
		return Number.isFinite(number)
			? { ok: true, value: number }
			: { ok: false, problem: t`Enter a number.` };
	};
	switch (controlFor(type, value)) {
		case "number":
			return (
				<WorkflowValuePopover<number>
					label={label}
					text={typeof value === "number" ? String(value) : ""}
					inputMode={type.kind === "integer" ? "numeric" : "decimal"}
					read={(text) => {
						const read = readNumber(text);
						if (!read.ok || read.value === undefined || type.kind !== "integer")
							return read;
						const whole = Math.trunc(read.value);
						if (whole !== read.value && atLeast === undefined)
							return { ok: false, problem: t`Enter a whole number.` };
						if (
							atLeast !== undefined &&
							(whole !== read.value || whole < atLeast)
						) {
							const least = i18n.number(atLeast);
							return {
								ok: false,
								problem: t`Enter a whole number of at least ${least}.`,
							};
						}
						return { ok: true, value: whole };
					}}
					onCommit={(next) => onChange(next)}
					startsOpen={startsOpen}
					onDismiss={onDismiss}
					invalid={invalid}
					describedBy={describedBy}
					className={chip}
				>
					{shown}
				</WorkflowValuePopover>
			);
		case "text":
			return (
				<WorkflowValuePopover<WorkflowValue>
					label={label}
					text={value == null ? "" : String(value)}
					isCode={tone === "code"}
					read={(text) => {
						const read =
							text === "" ? undefined : isScalar ? readScalar(text) : text;
						return isOrdered && typeof read === "boolean"
							? { ok: false, problem: t`Enter a number or a text.` }
							: { ok: true, value: read };
					}}
					onCommit={(next) => onChange(next)}
					invalid={invalid}
					describedBy={describedBy}
					className={chip}
				>
					{shown}
				</WorkflowValuePopover>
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
							value: choice,
						}));
			const chosen = choices.find((choice) => choice.value === value);
			return (
				<Select
					value={chosen?.key ?? null}
					onValueChange={(key) =>
						onChange(choices.find((choice) => choice.key === key)?.value)
					}
				>
					<SelectTrigger
						aria-label={label}
						aria-invalid={invalid || undefined}
						aria-describedby={describedBy}
						className={cn(chip, "data-[size=default]:h-auto gap-1 pe-1")}
					>
						{chosen?.label ?? shown}
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false} align="start">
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
					label={label}
					scope={scope}
					withInputs={pinsNetwork && !isNewNetwork}
					onPickInput={(name) => onChange({ $var: name })}
					onNewName={isNewNetwork ? (network) => onChange(network) : undefined}
					invalid={invalid}
					describedBy={describedBy}
					onPickNetwork={(network) => {
						const picked = { project: network.project, name: network.name };
						if (!pinsNetwork) return onChange(picked);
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
					className={chip}
				>
					{shown}
				</WorkflowNetworkChoice>
			);
		case "expression":
			return (
				<WorkflowExpressionValue
					label={label}
					text={
						value === undefined
							? ""
							: formatValue(value, typeof value !== "string")
					}
					placeholder={placeholder}
					network={form === null ? undefined : workflowExpressionNetwork(form)}
					problem={problem}
					describedBy={describedBy}
					onText={(text) => onChange(text === "" ? undefined : text)}
				/>
			);
		case "bound_change": {
			const change = readChangeOf(value);
			return (
				<span className="inline-flex items-center gap-1">
					<Select
						value={change.operation}
						onValueChange={(next) => {
							if (next === null) return;
							const readsNumber = readsNumberIn(scope, form?.variables ?? []);
							const read = readReference(change.operand);
							onChange({
								[next]:
									next === "$set" && read !== undefined && !readsNumber(read)
										? 0
										: operandFor(next, change.operand, readsNumber),
							});
						}}
					>
						<SelectTrigger
							aria-label={t`How ${lowerFirst(label)} changes`}
							className={cn(chip, "data-[size=default]:h-auto gap-1 pe-1")}
						>
							{words[change.operation]}
						</SelectTrigger>
						<SelectContent alignItemWithTrigger={false} align="start">
							{CHANGE_OPERATIONS.map((each) => (
								<SelectItem key={each} value={each}>
									{words[each]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<WorkflowValueControl
						type={NUMBER}
						value={change.operand ?? undefined}
						scope={scope}
						label={t`Amount of ${lowerFirst(label)}`}
						isOperand
						problem={problem}
						describedBy={describedBy}
						onChange={(next, alsoChange) =>
							onChange({ [change.operation]: next ?? null }, alsoChange)
						}
					/>
				</span>
			);
		}
		default:
			return (
				<WorkflowValueChip value={value} fallback={placeholder} tone={tone} />
			);
	}
}
