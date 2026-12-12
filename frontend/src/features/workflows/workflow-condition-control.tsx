import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { type ReactNode, useEffect, useId, useState } from "react";
import {
	type ConditionJoin,
	type ConditionTest,
	readCondition,
	writeCondition,
	writeTest,
} from "@/features/workflows/conditions";
import {
	CONDITION_CHIP_CLASS,
	CONDITION_REVEAL_CLASS,
	EMPTY_VALUE_CHIP_CLASS,
	FRAME_FIELD_CLASS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import { readsGone, type Scope } from "@/features/workflows/scope";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatValue } from "@/features/workflows/values";
import { WorkflowConditionTest } from "@/features/workflows/workflow-condition-test";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import { cn } from "@/lib/utils";
import { PlusIcon, XIcon } from "@/ui/icons";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

const lowerFirst = (text: string) =>
	text.charAt(0).toLowerCase() + text.slice(1);

const EMPTY: ConditionTest = {
	isNegated: false,
	left: null,
	operator: null,
	right: undefined,
};

/**
 * A loop's or an If's condition, built from tests joined by "and" or "or". A condition
 * of a shape the control cannot build reads as text that can only be cleared. `invalid`
 * marks a test that reads nothing yet; a test whose read is gone marks itself.
 */
export function WorkflowConditionControl({
	value,
	onChange,
	scope,
	label,
	isLoopTest,
	variant,
	invalid = false,
	describedBy,
}: {
	value: WorkflowValue | null | undefined;
	onChange: (value: WorkflowValue | null) => void;
	scope: Scope;
	label: string;
	isLoopTest: boolean;
	variant: "chip" | "field";
	invalid?: boolean;
	describedBy?: string;
}) {
	const { t, i18n } = useLingui();
	const chooserId = useId();
	const [focusedPart, setFocusedPart] = useState<number>();
	useEffect(() => {
		if (focusedPart === undefined) return;
		document.getElementById(`${chooserId}-${focusedPart}`)?.focus();
		setFocusedPart(undefined);
	}, [chooserId, focusedPart]);
	const { form, isReadOnly } = useWorkflowEditing();
	const condition = readCondition(value);
	const named = lowerFirst(label);
	if (isReadOnly)
		return (
			<WorkflowValueChip
				value={value ?? undefined}
				tone="condition"
				isGone={readsGone(value, scope, form?.variables ?? [], isLoopTest)}
				className={variant === "field" ? "min-h-7.5 text-sm" : undefined}
			/>
		);
	const shared = { scope, isLoopTest, invalid, describedBy };
	let body: ReactNode;
	if (condition.kind === "other")
		body = (
			<span
				className={cn(
					VALUE_CHIP_CLASS,
					CONDITION_CHIP_CLASS,
					"cursor-default font-mono",
				)}
			>
				{formatValue(condition.value, true)}
				<button
					type="button"
					aria-label={t`Clear ${named}`}
					onClick={() => onChange(null)}
					className="grid size-4 cursor-pointer place-items-center rounded-sm text-foreground-faint hover:text-foreground"
				>
					<XIcon aria-hidden className="size-3" />
				</button>
			</span>
		);
	else if (condition.kind === "test") {
		const { test } = condition;
		body = (
			<>
				<WorkflowConditionTest
					{...shared}
					test={test}
					label={label}
					chooserId={`${chooserId}-0`}
					onChange={(next) => onChange(writeTest(next))}
				/>
				{test.left !== null && (
					<button
						type="button"
						aria-label={t`Add a test to ${named}`}
						onClick={() => {
							onChange({ $all: [writeTest(test), null] });
							setFocusedPart(1);
						}}
						className={cn(
							VALUE_CHIP_CLASS,
							EMPTY_VALUE_CHIP_CLASS,
							CONDITION_REVEAL_CLASS,
						)}
					>
						<PlusIcon aria-hidden className="size-3" />
						{t`and`}
					</button>
				)}
			</>
		);
	} else {
		const { join, parts } = condition;
		const words: Record<ConditionJoin, string> = { $all: t`and`, $any: t`or` };
		// Keyed by place, not by content, so an edit to a test keeps its controls and focus.
		const places = parts.map((_, at) => `test-${at}`);
		const write = (next: (ConditionTest | null)[]) =>
			onChange(writeCondition({ kind: "join", join, parts: next }));
		body = (
			<>
				{parts.map((part, at) => {
					const n = i18n.number(at + 1);
					const partLabel = t`Test ${n} of ${named}`;
					return (
						<span key={places[at]} className="inline-flex items-center gap-1.5">
							{at > 0 && (
								<Select
									value={join}
									onValueChange={(next) => {
										if (next === "$all" || next === "$any")
											onChange(
												writeCondition({ kind: "join", join: next, parts }),
											);
									}}
								>
									<SelectTrigger
										aria-label={t`Join the tests of ${named}`}
										className="data-[size=default]:h-auto gap-1 border-transparent bg-transparent px-0 text-xs text-foreground-faint"
									>
										{words[join]}
									</SelectTrigger>
									<SelectContent alignItemWithTrigger={false} align="start">
										{(["$all", "$any"] as const).map((each) => (
											<SelectItem key={each} value={each}>
												{words[each]}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							)}
							<WorkflowConditionTest
								{...shared}
								test={part ?? EMPTY}
								label={partLabel}
								chooserId={`${chooserId}-${at}`}
								onChange={(next) =>
									write(
										parts.map((held, index) => (index === at ? next : held)),
									)
								}
							/>
							<button
								type="button"
								aria-label={t`Remove test ${n} of ${named}`}
								onClick={() => {
									write(parts.filter((_, index) => index !== at));
									setFocusedPart(Math.min(at, parts.length - 2));
								}}
								className="grid size-4 cursor-pointer place-items-center rounded-sm text-foreground-faint hover:text-foreground"
							>
								<XIcon aria-hidden className="size-3" />
							</button>
						</span>
					);
				})}
				<button
					type="button"
					aria-label={t`Add another test to ${named}`}
					onClick={() => {
						write([...parts, null]);
						setFocusedPart(parts.length);
					}}
					className={cn(VALUE_CHIP_CLASS, EMPTY_VALUE_CHIP_CLASS)}
				>
					<PlusIcon aria-hidden className="size-3" />
					{words[join]}
				</button>
			</>
		);
	}
	const className =
		"group/condition inline-flex min-w-0 flex-wrap items-center gap-1.5";
	if (variant === "chip") return <span className={className}>{body}</span>;
	return (
		<fieldset
			aria-label={label}
			aria-describedby={describedBy}
			className={cn(className, FRAME_FIELD_CLASS)}
		>
			{body}
		</fieldset>
	);
}
