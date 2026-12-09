import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { CanvasBlock } from "@/features/workflows/canvas-block";
import { ConditionEditor } from "@/features/workflows/condition-editor";
import { CHIP, FRAME_ICONS } from "@/features/workflows/constants";
import {
	countSteps,
	readFinishedWhen,
	setFinishedWhen,
	updateNode,
} from "@/features/workflows/form";
import type { ColumnFrame, Scope } from "@/features/workflows/layout";
import { NodeActions } from "@/features/workflows/node-actions";
import { handleNodeKeys } from "@/features/workflows/node-keys";
import { PassScrubber } from "@/features/workflows/pass-scrubber";
import { ReferenceMenu } from "@/features/workflows/reference-menu";
import { RefusalMessage } from "@/features/workflows/refusal-message";
import { StatusDot } from "@/features/workflows/status-dot";
import {
	buildStepKey,
	choosePass,
	enterPass,
	findRunNode,
	isSameUse,
	listLoopPasses,
	type PassPlace,
} from "@/features/workflows/statuses";
import { StepGlyph } from "@/features/workflows/step-glyph";
import { StepId } from "@/features/workflows/step-id";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useFolds, useIsFolded } from "@/features/workflows/use-folds";
import { useFrameWords } from "@/features/workflows/use-frame-words";
import { useStatusWords } from "@/features/workflows/use-status-words";
import {
	Choice,
	ListChips,
	ReferenceChip,
	ValueControl,
} from "@/features/workflows/value-control";
import {
	buildReferenceValue,
	formatValue,
	readReference,
} from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import { ChevronRightIcon } from "@/ui/icons";

const INTEGER = { kind: "integer", is_optional: false } as const;
// What a loop gives is the network its last pass gave.
const NETWORK = { kind: "network", is_optional: false } as const;
const LIST = { kind: "list", is_optional: false } as const;

/** A loop or a condition: a frame whose header is its sentence, its steps inside. */
export function NodeFrame({
	item,
	place,
}: {
	item: ColumnFrame;
	place: PassPlace;
}) {
	const { t } = useLingui();
	const editor = useEditor();
	const words = useStatusWords();
	const frameWords = useFrameWords();
	const { node } = item;
	const selected = useEditorStore(
		(state) =>
			state.selectedId === node.id &&
			isSameUse(state.selectedKey, buildStepKey(place, node.id)),
	);
	const focusId = useEditorStore((state) => state.focusId);
	const picked = useEditorStore((state) => state.passes);
	const header = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (focusId === node.id) {
			header.current?.focus();
			useEditorStore.setState({ focusId: undefined });
		}
	}, [focusId, node.id]);

	const key = buildStepKey(place, node.id);
	const runNode = findRunNode(editor.shown.nodes, node.id, place);
	const passes = listLoopPasses(editor.shown.nodes, key);
	const shownPass = choosePass(passes, picked[key]);
	const inner =
		node.kind === "condition" ? place : enterPass(place, node.id, shownPass);
	const refusal =
		editor.check.refusal?.step_id === node.id
			? editor.check.refusal
			: undefined;
	const Icon = FRAME_ICONS[node.kind];
	const frameLabel = frameWords[node.kind].label;
	const isStale =
		editor.shown.stale.has(node.id) && editor.shown.run !== undefined;
	const isFolded = useIsFolded(editor.draftKey, node.id);
	const fold = (next: boolean) =>
		useFolds.getState().setFolded(editor.draftKey, [node.id], next);
	const stepCount = countSteps(node);

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.target !== event.currentTarget) {
			// Escape from one of the node's values hands the focus back to the node.
			if (event.key === "Escape" && !event.defaultPrevented)
				event.currentTarget.focus();
			return;
		}
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			event.preventDefault();
			fold(event.key === "ArrowLeft");
			return;
		}
		handleNodeKeys(event, node.id, editor.edit, () => editor.form);
	};

	return (
		<div
			className={cn(
				"group/frame w-full max-w-5xl min-w-0 animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none rounded-2xl border border-border-strong bg-card/55 px-3.5 transition-shadow duration-200 motion-reduce:transition-none",
				isFolded ? "w-fit max-w-full bg-card shadow-xs" : "pb-3",
				selected && "border-brand ring-3 ring-brand-soft",
				isStale && "border-dashed",
				refusal !== undefined && "border-destructive",
				runNode?.status === "skipped" && "opacity-50",
			)}
		>
			<div className="group/node relative -ms-2 flex items-start gap-3 py-2">
				<div
					ref={header}
					tabIndex={0}
					role="treeitem"
					aria-selected={selected}
					data-node-id={node.id}
					aria-label={t`${frameLabel} ${node.id}`}
					onClick={() =>
						useEditorStore.getState().select(node.id, undefined, key)
					}
					onFocus={(event) => {
						if (event.target === event.currentTarget)
							useEditorStore.getState().select(node.id, undefined, key);
					}}
					onKeyDown={onKeyDown}
					draggable={!editor.isReadOnly}
					onDragStart={(event) => {
						event.dataTransfer.effectAllowed = "move";
						event.dataTransfer.setData("text/plain", node.id);
						useEditorStore.setState({ dragId: node.id });
					}}
					onDragEnd={() => useEditorStore.setState({ dragId: undefined })}
					className="grid min-w-0 flex-1 gap-0.5 rounded-xl py-0.5 ps-0.5 pe-1.5 outline-none focus-visible:ring-2 focus-visible:ring-brand"
				>
					{/* What the frame tests or walks wraps; how a loop stops and what it gives take a line of their own. */}
					<span className="flex min-h-7 min-w-0 items-start gap-1.5">
						<button
							type="button"
							aria-expanded={!isFolded}
							aria-label={isFolded ? t`Unfold ${node.id}` : t`Fold ${node.id}`}
							title={isFolded ? t`Unfold (→)` : t`Fold (←)`}
							onClick={(event) => {
								event.stopPropagation();
								fold(!isFolded);
							}}
							className="-me-1 mt-1.5 grid size-4 shrink-0 place-items-center rounded-sm text-foreground-faint hover:bg-accent hover:text-foreground"
						>
							<ChevronRightIcon
								className={cn(
									"size-3.5 transition-transform duration-150 motion-reduce:transition-none",
									!isFolded && "rotate-90",
								)}
							/>
						</button>
						<StepGlyph icon={Icon} flow="neutral" className="mt-0.5" />
						<b className="shrink-0 text-sm leading-7">{frameLabel}</b>
						<span className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5">
							<FrameSentence
								item={item}
								part="lead"
								isRefused={refusal !== undefined}
							/>
							{isFolded && (
								<span className="text-xs text-foreground-faint">
									{t`· ${plural(stepCount, { one: "# step", other: "# steps" })}`}
								</span>
							)}
						</span>
					</span>
					{node.kind === "loop_until" && !isFolded && (
						<span className="flex min-w-0 flex-wrap items-center gap-1.5 ps-12">
							<FrameSentence
								item={item}
								part="detail"
								isRefused={refusal !== undefined}
							/>
						</span>
					)}
				</div>
				<span className="flex h-8 min-w-0 shrink-0 items-center gap-2 whitespace-nowrap">
					<StepId id={node.id} />
					{runNode !== undefined && runNode.status !== "not_started" && (
						<span className="inline-flex items-center gap-1.5 text-xs text-foreground-faint">
							<StatusDot status={runNode.status} />
							{runNode.status !== "succeeded" && words(runNode.status)}
						</span>
					)}
					{node.kind !== "condition" && (
						<PassScrubber
							loopKey={key}
							passes={passes}
							shown={shownPass}
							limit={
								node.kind === "loop_until"
									? typeof node.max_passes === "number"
										? node.max_passes
										: undefined
									: node.kind === "for_each" && Array.isArray(node.items)
										? node.items.length
										: undefined
							}
							isForEach={node.kind === "for_each"}
						/>
					)}
				</span>
				{/* Above the frame's corner, clear of the header's own controls. */}
				<NodeActions
					id={node.id}
					stepKey={key}
					hasOutput={false}
					className="end-2 bottom-full -mb-px"
				/>
			</div>
			{refusal !== undefined && (
				<div
					role="alert"
					className="mb-2 grid max-w-lg gap-0.5 rounded-lg border border-destructive/45 bg-popover px-3 py-2 text-xs"
				>
					<span className="text-sm font-semibold">{t`The check refused this loop`}</span>
					<span className="text-foreground-secondary">
						<RefusalMessage message={refusal.message} />
					</span>
				</div>
			)}
			{isFolded ? null : item.blocks.length === 1 &&
				item.blocks[0] !== undefined ? (
				<CanvasBlock
					items={item.blocks[0].items}
					block={item.blocks[0].ref}
					takes={item.blocks[0].takes}
					place={inner}
					emptyLabel={t`Add the first step of a pass`}
				/>
			) : (
				<div className="flex flex-wrap items-start gap-6">
					{item.blocks.map((block) => (
						<div key={block.ref.branch} className="grid min-w-60 gap-1">
							<span className="text-xs font-semibold tracking-wider text-foreground-faint uppercase">
								{block.ref.branch === "then" ? t`Then` : t`Otherwise`}
							</span>
							<CanvasBlock
								items={block.items}
								block={block.ref}
								takes={block.takes}
								place={inner}
								emptyLabel={t`Nothing: passes on what it read`}
							/>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

function FrameSentence({
	item,
	part,
	isRefused,
}: {
	item: ColumnFrame;
	part: "lead" | "detail";
	isRefused: boolean;
}) {
	const { t } = useLingui();
	const { edit } = useEditor();
	const { node } = item;
	const glue = (text: string) => (
		<span className="text-xs text-foreground-faint">{text}</span>
	);
	const change = (patch: Record<string, unknown>, coalesce?: string) =>
		edit(
			(form) =>
				updateNode(
					form,
					node.id,
					(held) => ({ ...held, ...patch }) as typeof held,
				),
			coalesce,
		);
	if (part === "detail" && node.kind !== "loop_until") return null;
	if (node.kind === "loop_until" && part === "lead") {
		const test = readFinishedWhen(node);
		return (
			<ConditionEditor
				value={test?.condition ?? null}
				scope={buildBodyScope(item)}
				isRefused={isRefused && (test?.condition ?? null) === null}
				label={t`Finished when`}
				placeholder={t`needs a test: choose one`}
				onChange={(value) =>
					edit((form) => setFinishedWhen(form, node.id, { condition: value }))
				}
			/>
		);
	}
	if (node.kind === "loop_until") {
		const test = readFinishedWhen(node);
		return (
			<>
				{glue(t`at most`)}
				<ValueControl
					type={INTEGER}
					value={node.max_passes ?? undefined}
					onChange={(value) =>
						change({ max_passes: value ?? null }, `${node.id}:max`)
					}
					scope={item.scope}
					label={t`Pass limit`}
				/>
				{glue(t`passes, then`)}
				<Choice
					label={t`At the limit`}
					shown={node.on_limit === "stop" ? t`stop` : t`carry on`}
					choices={[
						{
							key: "stop",
							label: t`stop`,
							onSelect: () => change({ on_limit: "stop" }),
						},
						{
							key: "continue",
							label: t`carry on`,
							onSelect: () => change({ on_limit: "continue" }),
						},
					]}
				/>
				{glue(t`· gives`)}
				<GivesPicker
					value={test?.value ?? null}
					scope={buildBodyScope(item)}
					label={t`What the loop gives`}
					placeholder={t`choose what it gives`}
					onChange={(value) =>
						edit((form) =>
							setFinishedWhen(form, node.id, { value: value ?? null }),
						)
					}
				/>
			</>
		);
	}
	if (node.kind === "for_each") {
		const reference = readReference(node.items);
		return (
			<>
				<span
					className={cn(CHIP, "border border-border-strong font-mono")}
				>{t`item`}</span>
				{glue(t`in`)}
				{reference !== undefined ? (
					<ReferenceChip
						reference={reference}
						wants={LIST}
						scope={item.scope}
						label={t`Items`}
						onPick={(next) => change({ items: buildReferenceValue(next) })}
					/>
				) : Array.isArray(node.items) && node.items.length > 0 ? (
					// A list written in place, which the server refuses: it reads a step's list.
					<ListChips
						label={t`Items`}
						items={node.items}
						itemType={undefined}
						onChange={(items) => change({ items })}
					/>
				) : (
					<ReferenceMenu
						scope={item.scope}
						wants={LIST}
						label={t`Items`}
						onPick={(next) => change({ items: buildReferenceValue(next) })}
						className={cn(
							CHIP,
							"border border-dashed border-border-strong text-foreground-faint hover:bg-accent",
						)}
					>
						{t`needs a list: choose a step that gives one`}
					</ReferenceMenu>
				)}
			</>
		);
	}
	if (node.kind !== "condition") return null;
	return (
		<ConditionEditor
			value={node.condition}
			scope={item.scope}
			isRefused={isRefused}
			label={t`Condition`}
			placeholder={t`needs a test: choose one`}
			onChange={(value) => change({ condition: value })}
		/>
	);
}

// A loop's test reads the steps of its own body.
function buildBodyScope(item: ColumnFrame): Scope {
	const body = item.blocks[0];
	return {
		outputs: [
			...item.scope.outputs,
			...(body?.items ?? []).map((held) => ({ id: held.id, type: held.gives })),
		],
		loops: [...item.scope.loops, { id: item.id, kind: "loop_until" }],
	};
}

function GivesPicker({
	value,
	scope,
	label,
	isRefused,
	placeholder,
	onChange,
}: {
	value: WorkflowValue | null;
	scope: Scope;
	label: string;
	isRefused?: boolean;
	placeholder?: string;
	onChange: (value: WorkflowValue | undefined) => void;
}) {
	const { t } = useLingui();
	const reference = readReference(value);
	if (reference !== undefined)
		return (
			<ReferenceChip
				reference={reference}
				scope={scope}
				wants={NETWORK}
				label={label}
				isRefused={isRefused}
				onPick={(next) => onChange(buildReferenceValue(next))}
			/>
		);
	if (value === null || value === undefined)
		return (
			<ReferenceMenu
				scope={scope}
				wants={NETWORK}
				label={label}
				onPick={(next) => onChange(buildReferenceValue(next))}
				className={cn(
					CHIP,
					"border border-dashed border-border-strong text-foreground-faint hover:bg-accent",
					isRefused && "border-destructive text-destructive",
				)}
			>
				{placeholder ?? t`choose a test`}
			</ReferenceMenu>
		);
	return (
		<ReferenceMenu
			scope={scope}
			wants={NETWORK}
			label={label}
			onPick={(next) => onChange(buildReferenceValue(next))}
			className={cn(CHIP, "bg-accent font-mono hover:bg-secondary")}
		>
			{formatValue(value)}
		</ReferenceMenu>
	);
}
