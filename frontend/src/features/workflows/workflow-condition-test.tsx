import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import {
	type ConditionOperator,
	type ConditionTest,
	changeLeft,
	changeOperator,
	comparedWith,
	operandTypeFor,
	operatorsFor,
	readsPassBefore,
	takesNetworkLiteral,
} from "@/features/workflows/conditions";
import {
	CONDITION_CHIP_CLASS,
	CONDITION_REVEAL_CLASS,
	EMPTY_VALUE_CHIP_CLASS,
	PROBLEM_CHIP_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { isReadable, type Scope, testedType } from "@/features/workflows/scope";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	buildReferenceValue,
	formatReference,
	type Reference,
	readReference,
} from "@/features/workflows/values";
import { WorkflowReferenceChip } from "@/features/workflows/workflow-reference-chip";
import { WorkflowReferenceMenu } from "@/features/workflows/workflow-reference-menu";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { cn } from "@/lib/utils";
import { XIcon } from "@/ui/icons";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

const IS_TRUE = "is-true";

const TEXT: WorkflowStepValueType = { kind: "string", is_nullable: false };

const lowerFirst = (text: string) =>
	text.charAt(0).toLowerCase() + text.slice(1);

/** One test of a condition: what it reads, then "is true", or an operator and what it compares with. */
export function WorkflowConditionTest({
	test,
	onChange,
	scope,
	label,
	isLoopTest,
	invalid = false,
	describedBy,
	chooserId,
}: {
	test: ConditionTest;
	onChange: (test: ConditionTest) => void;
	scope: Scope;
	label: string;
	isLoopTest: boolean;
	invalid?: boolean;
	describedBy?: string;
	// The id of the button that chooses what a test that reads nothing yet reads.
	chooserId?: string;
}) {
	const { t } = useLingui();
	const variables = useWorkflowEditing().form?.variables ?? [];
	const named = lowerFirst(label);
	const { left } = test;
	const typeOf = (reference: Reference) =>
		testedType(reference, scope, variables);
	const isGone = (reference: Reference) =>
		!isReadable(scope, variables, reference, isLoopTest);
	const pick = (next: Reference) =>
		onChange(
			changeLeft(
				test,
				next,
				typeOf,
				readsPassBefore(next, scope, isLoopTest),
				scope,
			),
		);
	if (left === null)
		return (
			<WorkflowReferenceMenu
				id={chooserId}
				scope={scope}
				label={t`Choose what ${named} reads`}
				isLoopTest={isLoopTest}
				invalid={invalid}
				describedBy={invalid ? describedBy : undefined}
				onPick={(next) => onChange({ ...test, left: next })}
				className={cn(
					VALUE_CHIP_CLASS,
					EMPTY_VALUE_CHIP_CLASS,
					invalid && PROBLEM_CHIP_CLASS,
				)}
			>
				{t`choose a test`}
			</WorkflowReferenceMenu>
		);
	const leftType = typeOf(left);
	const operators = operatorsFor(leftType);
	const words: Record<ConditionOperator | typeof IS_TRUE, string> = {
		[IS_TRUE]: t`is true`,
		"<": "<",
		"<=": "≤",
		">": ">",
		">=": "≥",
		"==": "=",
		"!=": "≠",
	};
	const isLeftGone = isGone(left);
	const previous =
		typeof test.right === "object" &&
		test.right !== null &&
		!Array.isArray(test.right) &&
		"$previous" in test.right
			? readReference(test.right.$previous)
			: undefined;
	const previousOf =
		previous === undefined ||
		formatReference(previous) === formatReference(left)
			? undefined
			: formatReference(previous);
	const operand = operandTypeFor(leftType, test.operator);
	const rightRead = readReference(test.right);
	const isRightGone = rightRead !== undefined && isGone(rightRead);
	const isPreviousGone = previous !== undefined && isGone(previous);
	const readsPrevious = readsPassBefore(left, scope, isLoopTest);
	return (
		<span className="inline-flex flex-wrap items-center gap-1.5">
			<button
				type="button"
				aria-pressed={test.isNegated}
				aria-label={t`Turn ${named} around`}
				onClick={() => onChange({ ...test, isNegated: !test.isNegated })}
				className={cn(
					VALUE_CHIP_CLASS,
					test.isNegated
						? "border-brand/45 font-semibold text-brand"
						: cn(CONDITION_REVEAL_CLASS, "text-foreground-faint"),
				)}
			>
				{t`not`}
			</button>
			<WorkflowReferenceChip
				id={chooserId}
				reference={left}
				scope={scope}
				label={label}
				isLoopTest={isLoopTest}
				invalid={isLeftGone}
				describedBy={isLeftGone ? describedBy : undefined}
				onPick={pick}
				className={isLeftGone ? undefined : CONDITION_CHIP_CLASS}
			/>
			<Select
				value={test.operator ?? IS_TRUE}
				onValueChange={(next) => {
					if (next === null) return;
					onChange(
						changeOperator(
							test,
							next === IS_TRUE ? null : (next as ConditionOperator),
							typeOf,
							scope,
						),
					);
				}}
			>
				<SelectTrigger
					aria-label={t`How ${named} compares`}
					className={cn(
						VALUE_CHIP_CLASS,
						"data-[size=default]:h-auto gap-1 pe-1",
						test.operator === null &&
							!operators.includes(null) &&
							EMPTY_VALUE_CHIP_CLASS,
					)}
				>
					{test.operator === null
						? operators.includes(null)
							? words[IS_TRUE]
							: t`compare`
						: words[test.operator]}
				</SelectTrigger>
				<SelectContent alignItemWithTrigger={false} align="start">
					{operators.map((operator) => (
						<SelectItem key={operator ?? IS_TRUE} value={operator ?? IS_TRUE}>
							{words[operator ?? IS_TRUE]}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{test.operator !== null &&
				(previous !== undefined ? (
					<button
						type="button"
						aria-label={t`Compare ${named} with a value instead`}
						onClick={() => onChange({ ...test, right: undefined })}
						aria-invalid={isPreviousGone || undefined}
						className={cn(
							VALUE_CHIP_CLASS,
							"text-brand",
							isPreviousGone &&
								"border-dashed border-destructive text-destructive",
						)}
					>
						{previousOf === undefined
							? t`a pass before`
							: t`${previousOf} a pass before`}
						{isPreviousGone && <span>{t`· needs a source`}</span>}
						<XIcon aria-hidden className="size-3 text-foreground-faint" />
					</button>
				) : (
					<>
						<WorkflowValueControl
							type={operand === "scalar" ? TEXT : operand}
							isScalar={operand === "scalar"}
							isOrdered={test.operator !== "==" && test.operator !== "!="}
							wants={comparedWith(leftType, test.operator)}
							readsOnly={
								leftType?.kind === "network_ref" &&
								!takesNetworkLiteral(left, leftType, scope)
							}
							value={test.right}
							scope={scope}
							label={t`What ${named} compares with`}
							placeholder={t`a value`}
							isLoopTest={isLoopTest}
							invalid={isRightGone}
							describedBy={isRightGone ? describedBy : undefined}
							onChange={(next) => onChange({ ...test, right: next })}
						/>
						{leftType?.is_nullable &&
							(test.operator === "==" || test.operator === "!=") &&
							test.right !== null && (
								<button
									type="button"
									aria-label={t`Compare ${named} with none`}
									onClick={() => onChange({ ...test, right: null })}
									className={cn(
										VALUE_CHIP_CLASS,
										CONDITION_REVEAL_CLASS,
										"text-foreground-faint",
									)}
								>
									{t`none`}
								</button>
							)}
						{readsPrevious && (
							<button
								type="button"
								aria-label={t`Compare ${named} with its value a pass before`}
								onClick={() =>
									onChange({
										...test,
										right: { $previous: buildReferenceValue(left) },
									})
								}
								className={cn(
									VALUE_CHIP_CLASS,
									CONDITION_REVEAL_CLASS,
									"text-foreground-faint",
								)}
							>
								{t`a pass before`}
							</button>
						)}
					</>
				))}
		</span>
	);
}
