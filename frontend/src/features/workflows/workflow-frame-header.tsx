import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { ReactNode } from "react";
import { FRAME_ICONS } from "@/features/workflows/constants";
import {
	countSteps,
	listFinishedWhen,
	removeFinishedWhen,
	setFinishedWhen,
	setFrameField,
} from "@/features/workflows/form";
import type { ColumnFrame } from "@/features/workflows/layout";
import {
	findFinishedWhenScopes,
	findScope,
	findTestScope,
	isWholeNumber,
	readsGone,
	type Scope,
} from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFrameEdit } from "@/features/workflows/use-workflow-frame-edit";
import { readReference } from "@/features/workflows/values";
import { WorkflowConditionControl } from "@/features/workflows/workflow-condition-control";
import { WorkflowFrameLimit } from "@/features/workflows/workflow-frame-limit";
import { WorkflowFrameReference } from "@/features/workflows/workflow-frame-reference";
import { WorkflowNodeStatus } from "@/features/workflows/workflow-node-status";
import { WorkflowNodeToolbar } from "@/features/workflows/workflow-node-toolbar";
import { WorkflowPassCircles } from "@/features/workflows/workflow-pass-circles";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import {
	WorkflowValueChip,
	type WorkflowValueTone,
} from "@/features/workflows/workflow-value-chip";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ChevronRightIcon, XIcon } from "@/ui/icons";

const INTEGER: WorkflowStepValueType = { kind: "integer", is_nullable: false };

const REMOVE_CLASS =
	"grid size-4 cursor-pointer place-items-center rounded-sm text-foreground-faint hover:text-foreground";

function Glue({ children }: { children: ReactNode }) {
	return <span className="text-xs text-foreground-faint">{children}</span>;
}

function Slot({
	value,
	tone,
	isGone = false,
}: {
	value: WorkflowValue | undefined;
	tone?: WorkflowValueTone;
	isGone?: boolean;
}) {
	if (value === undefined)
		return (
			<span
				data-slot="empty-value"
				className="inline-flex h-5.5 w-10 rounded-md border border-dashed border-border-strong"
			/>
		);
	return <WorkflowValueChip value={value} tone={tone} isGone={isGone} />;
}

/** A frame's sentence: what it tests or walks, and for a loop how it stops and what it gives. */
export function WorkflowFrameHeader({
	item,
	label,
	isSelected,
	isFolded,
	onFold,
	handleRef,
}: {
	item: ColumnFrame;
	label: string;
	isSelected: boolean;
	isFolded: boolean;
	onFold: () => void;
	handleRef?: (element: Element | null) => void;
}) {
	const { t, i18n } = useLingui();
	const { node } = item;
	const { form, edit, isReadOnly } = useWorkflowEditing();
	const isEditable = form !== null && !isReadOnly;
	const editFrame = useWorkflowFrameEdit();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	const variables = form?.variables ?? [];
	const scope: Scope = (form &&
		findScope(form, steps, node.id, signatures)) ?? {
		outputs: [],
	};
	const isGone = (value: unknown) => readsGone(value, scope, variables);
	const setField = (
		field: Parameters<typeof setFrameField>[2],
		value: WorkflowValue | undefined,
	) =>
		editFrame(
			(current) => setFrameField(current, node.id, field, value),
			`${node.id}:${field}`,
		);
	let lead: ReactNode;
	let detail: ReactNode;
	let more: ReactNode;
	const isTrue = (condition: WorkflowValue | undefined) =>
		readReference(condition) !== undefined && <Glue>{t`is true`}</Glue>;
	if (node.kind === "loop_until") {
		const tests = listFinishedWhen(node);
		const [first, ...rest] = tests;
		const testScopes =
			form === null
				? []
				: findFinishedWhenScopes(form, steps, node.id, signatures);
		const endScope =
			form === null ? scope : findTestScope(form, steps, node.id, signatures);
		const isGoneInTest = (value: unknown, index: number) =>
			readsGone(value, testScopes[index] ?? scope, variables, true);
		const conditionOf = (index: number, value: WorkflowValue | undefined) => {
			const n = i18n.number(index + 1);
			return !isEditable ? (
				<>
					<Slot
						value={value}
						tone="condition"
						isGone={isGoneInTest(value, index)}
					/>
					{isTrue(value)}
				</>
			) : (
				<WorkflowConditionControl
					value={value}
					scope={endScope}
					label={
						index === 0 ? t`Test of ${node.id}` : t`Test ${n} of ${node.id}`
					}
					isLoopTest
					variant="chip"
					onChange={(next) =>
						edit(
							(current) =>
								setFinishedWhen(current, node.id, index, { condition: next }),
							`${node.id}:test:${index}:condition`,
						)
					}
				/>
			);
		};
		const givesOf = (index: number, value: WorkflowValue | undefined) => {
			const n = i18n.number(index + 1);
			return !isEditable ? (
				<Slot value={value} isGone={isGoneInTest(value, index)} />
			) : (
				<WorkflowFrameReference
					value={value}
					wants={endScope.loopInput}
					scope={endScope}
					label={
						index === 0
							? t`What ${node.id} gives`
							: t`What test ${n} of ${node.id} gives`
					}
					onChange={(next) =>
						editFrame(
							(current: WorkflowForm) =>
								setFinishedWhen(current, node.id, index, {
									value: next ?? null,
								}),
							`${node.id}:test:${index}:value`,
						)
					}
				/>
			);
		};
		lead = conditionOf(0, first?.condition ?? undefined);
		detail = (
			<>
				<Glue>{t`at most`}</Glue>
				{!isEditable ? (
					<Slot
						value={node.max_passes ?? undefined}
						isGone={isGone(node.max_passes)}
					/>
				) : (
					<WorkflowValueControl
						type={INTEGER}
						wants={isWholeNumber}
						atLeast={1}
						value={node.max_passes ?? undefined}
						scope={scope}
						label={t`Most passes of ${node.id}`}
						onChange={(next) => setField("max_passes", next)}
					/>
				)}
				<Glue>
					{typeof node.max_passes === "number"
						? plural(node.max_passes, {
								one: "pass, then",
								other: "passes, then",
							})
						: t`passes, then`}
				</Glue>
				{!isEditable ? (
					<WorkflowValueChip
						value={node.on_limit === "stop" ? t`stop` : t`carry on`}
					/>
				) : (
					<WorkflowFrameLimit
						value={node.on_limit}
						label={t`What ${node.id} does at its limit`}
						onChange={(next) => setField("on_limit", next)}
					/>
				)}
				<Glue>{t`· gives`}</Glue>
				{givesOf(0, first?.value)}
			</>
		);
		const places = rest.map((_, at) => `test-${at}`);
		more = rest.map((test, at) => {
			const index = at + 1;
			return (
				<span
					key={places[at]}
					className="group/test flex min-w-0 flex-wrap items-center gap-1.5 ps-14"
				>
					<Glue>{t`or`}</Glue>
					{conditionOf(index, test.condition ?? undefined)}
					<Glue>{t`· gives`}</Glue>
					{givesOf(index, test.value)}
					{isEditable && (
						<button
							type="button"
							aria-label={t`Remove this test from ${node.id}`}
							onClick={() =>
								edit((current) => removeFinishedWhen(current, node.id, index))
							}
							className={cn(
								REMOVE_CLASS,
								"invisible group-hover/test:visible group-focus-within/test:visible focus-visible:visible",
							)}
						>
							<XIcon aria-hidden className="size-3" />
						</button>
					)}
				</span>
			);
		});
	} else if (node.kind === "for_each") {
		lead = (
			<>
				<WorkflowValueChip value={t`item`} tone="code" />
				<Glue>{t`in`}</Glue>
				{!isEditable ? (
					<Slot value={node.items ?? undefined} isGone={isGone(node.items)} />
				) : (
					<WorkflowFrameReference
						value={node.items ?? undefined}
						wants="items"
						scope={scope}
						label={t`Items of ${node.id}`}
						onChange={(next) => setField("items", next)}
					/>
				)}
			</>
		);
		if (node.start != null)
			detail = (
				<>
					<Glue>{t`starting from`}</Glue>
					{!isEditable ? (
						<Slot value={node.start} isGone={isGone(node.start)} />
					) : (
						<>
							<WorkflowFrameReference
								value={node.start}
								scope={scope}
								label={t`Start of ${node.id}`}
								onChange={(next) => setField("start", next)}
							/>
							<button
								type="button"
								aria-label={t`Remove the start of ${node.id}`}
								onClick={() => setField("start", undefined)}
								className={REMOVE_CLASS}
							>
								<XIcon aria-hidden className="size-3" />
							</button>
						</>
					)}
				</>
			);
	} else {
		lead = !isEditable ? (
			<Slot
				value={node.condition ?? undefined}
				tone="condition"
				isGone={isGone(node.condition)}
			/>
		) : (
			<WorkflowConditionControl
				value={node.condition}
				scope={scope}
				label={t`Condition of ${node.id}`}
				isLoopTest={false}
				variant="chip"
				onChange={(next) =>
					edit(
						(current) => setFrameField(current, node.id, "condition", next),
						`${node.id}:condition`,
					)
				}
			/>
		);
	}
	return (
		<div ref={handleRef} className="group/header flex items-start gap-3 py-2">
			<div className="grid min-w-0 flex-1 gap-1">
				<span className="flex min-h-7 min-w-0 flex-wrap items-center gap-1.5">
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={isFolded ? t`Unfold ${node.id}` : t`Fold ${node.id}`}
						onClick={onFold}
						className="text-foreground-faint"
					>
						<ChevronRightIcon
							className={cn(
								"size-3.5 transition-transform motion-reduce:transition-none",
								!isFolded && "rotate-90",
							)}
						/>
					</Button>
					<WorkflowStepIcon tone="node" icon={FRAME_ICONS[node.kind]} />
					<b className="text-sm">{label}</b>
					{lead}
				</span>
				{!isFolded && detail !== undefined && (
					<span className="flex min-w-0 flex-wrap items-center gap-1.5 ps-14">
						{detail}
					</span>
				)}
				{!isFolded && more}
			</div>
			<span className="flex h-7 shrink-0 items-center gap-1.5">
				{isFolded ? (
					<span className="text-sm text-foreground-secondary">
						{plural(countSteps(node), { one: "# step", other: "# steps" })}
					</span>
				) : (
					<span className="font-mono text-xs text-foreground-faint">
						{node.id}
					</span>
				)}
				<WorkflowNodeStatus path={item.path} />
				{(node.kind === "loop_until" || node.kind === "for_each") && (
					<WorkflowPassCircles loopId={item.path} />
				)}
			</span>
			<WorkflowNodeToolbar
				path={item.path}
				className={cn(
					"invisible -my-0.5 group-hover/header:visible group-focus-visible/frame:visible group-focus-within/header:visible has-data-popup-open:visible",
					isSelected && "visible",
				)}
			/>
		</div>
	);
}
