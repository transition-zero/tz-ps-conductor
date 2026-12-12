import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { ReactNode } from "react";
import {
	EMPTY_VALUE_CHIP_CLASS,
	FRAME_ICONS,
	VALUE_CHIP_CLASS,
} from "@/features/workflows/constants";
import {
	addFinishedWhen,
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
	readsGone,
	type Scope,
} from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { useWorkflowFrameEdit } from "@/features/workflows/use-workflow-frame-edit";
import { readReference } from "@/features/workflows/values";
import { WorkflowConditionControl } from "@/features/workflows/workflow-condition-control";
import { WorkflowFrameLimit } from "@/features/workflows/workflow-frame-limit";
import { WorkflowFrameReference } from "@/features/workflows/workflow-frame-reference";
import { WorkflowNodeToolbar } from "@/features/workflows/workflow-node-toolbar";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import {
	WorkflowValueChip,
	type WorkflowValueTone,
} from "@/features/workflows/workflow-value-chip";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, PlusIcon, XIcon } from "@/ui/icons";

const INTEGER: WorkflowStepValueType = { kind: "integer", is_nullable: false };

const LIST: WorkflowStepValueType = { kind: "list", is_nullable: false };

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
	const { t } = useLingui();
	const { node } = item;
	const { form, edit } = useWorkflowEditing();
	const editFrame = useWorkflowFrameEdit();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const variables = form?.variables ?? [];
	const scope: Scope = (form && findScope(form, steps, node.id)) ?? {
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
			form === null ? [] : findFinishedWhenScopes(form, steps, node.id);
		const endScope =
			form === null ? scope : findTestScope(form, steps, node.id);
		const isGoneInTest = (value: unknown, index: number) =>
			readsGone(value, testScopes[index] ?? scope, variables, true);
		const conditionOf = (index: number, value: WorkflowValue | undefined) => {
			const n = index + 1;
			return form === null ? (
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
			const n = index + 1;
			return form === null ? (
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
				{form === null ? (
					<Slot
						value={node.max_passes ?? undefined}
						isGone={isGone(node.max_passes)}
					/>
				) : (
					<WorkflowValueControl
						type={INTEGER}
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
				{form === null ? (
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
				{form !== null && (
					<button
						type="button"
						aria-label={t`Add a test to ${node.id}`}
						onClick={() => edit((current) => addFinishedWhen(current, node.id))}
						className={cn(
							VALUE_CHIP_CLASS,
							EMPTY_VALUE_CHIP_CLASS,
							"invisible group-hover/header:visible group-focus-within/header:visible focus-visible:visible",
						)}
					>
						<PlusIcon aria-hidden className="size-3" />
						{t`or`}
					</button>
				)}
			</>
		);
		more = rest.map((test, at) => {
			const index = at + 1;
			return (
				<span
					key={node.body.indexOf(test)}
					className="group/test flex min-w-0 flex-wrap items-center gap-1.5 ps-14"
				>
					<Glue>{t`or`}</Glue>
					{conditionOf(index, test.condition ?? undefined)}
					<Glue>{t`· gives`}</Glue>
					{givesOf(index, test.value)}
					{form !== null && (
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
				{form === null ? (
					<Slot value={node.items ?? undefined} isGone={isGone(node.items)} />
				) : (
					<WorkflowFrameReference
						value={node.items ?? undefined}
						wants={LIST}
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
					{form === null ? (
						<Slot value={node.start} isGone={isGone(node.start)} />
					) : (
						<>
							<WorkflowFrameReference
								value={node.start}
								scope={scope}
								label={t`Start of ${node.id}`}
								canClear={false}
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
		lead =
			form === null ? (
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
					<button
						type="button"
						aria-label={isFolded ? t`Unfold ${node.id}` : t`Fold ${node.id}`}
						onClick={onFold}
						className="grid size-5 cursor-pointer place-items-center rounded-md text-foreground-faint outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand-soft"
					>
						<ChevronRightIcon
							className={cn(
								"size-3.5 transition-transform motion-reduce:transition-none",
								!isFolded && "rotate-90",
							)}
						/>
					</button>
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
			{isFolded ? (
				<span className="flex h-7 shrink-0 items-center text-sm text-foreground-secondary">
					{plural(countSteps(node), { one: "# step", other: "# steps" })}
				</span>
			) : (
				<span className="flex h-7 shrink-0 items-center font-mono text-xs text-foreground-faint">
					{node.id}
				</span>
			)}
			<WorkflowNodeToolbar
				id={node.id}
				className={cn(
					"invisible -my-0.5 group-hover/header:visible group-focus-visible/frame:visible focus-within:visible has-data-popup-open:visible",
					isSelected && "visible",
				)}
			/>
		</div>
	);
}
