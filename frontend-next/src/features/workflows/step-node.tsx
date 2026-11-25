import { useLingui } from "@lingui/react/macro";
import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	CHIP,
	EDIT_ONLY,
	FLOW_ICONS,
	STEP_ICONS,
} from "@/features/workflows/constants";
import { setArgument } from "@/features/workflows/form";
import { FunctionFrame } from "@/features/workflows/function-frame";
import type { ColumnStep } from "@/features/workflows/layout";
import { NodeActions } from "@/features/workflows/node-actions";
import { handleNodeKeys } from "@/features/workflows/node-keys";
import { NodeOutput } from "@/features/workflows/node-output";
import { RefusalMessage } from "@/features/workflows/refusal-message";
import { readRefusedParameter } from "@/features/workflows/refusals";
import { StatusDot } from "@/features/workflows/status-dot";
import {
	buildStepKey,
	findRunNode,
	hasOutput,
	isSameUse,
	type PassPlace,
} from "@/features/workflows/statuses";
import { StepGlyph } from "@/features/workflows/step-glyph";
import { StepId } from "@/features/workflows/step-id";
import {
	findInputParameter,
	readFlowType,
	stepLabel,
} from "@/features/workflows/steps";
import { useChangeWords } from "@/features/workflows/use-change-words";
import { useEditor, useIsReadOnly } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useElapsedWords } from "@/features/workflows/use-elapsed-words";
import { useFolds, useIsFolded } from "@/features/workflows/use-folds";
import { useKindWords } from "@/features/workflows/use-kind-words";
import { useNow } from "@/features/workflows/use-now";
import { useStatusWords } from "@/features/workflows/use-status-words";
import {
	Choice,
	InlineInput,
	ValueControl,
} from "@/features/workflows/value-control";
import {
	CHANGE_OPERATIONS,
	type ChangeOperation,
	readChange,
	readReference,
} from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import {
	ChevronRightIcon,
	FunctionSquareIcon,
	PlusIcon,
	XIcon,
} from "@/ui/icons";

const HIDDEN_LABELS = new Set(["component_type", "name", "expression", "year"]);

/** A step as one line: its icon, its label, then each value as the control its type calls for. */
export function StepNode({
	item,
	place,
}: {
	item: ColumnStep;
	place: PassPlace;
}) {
	const { t } = useLingui();
	const editor = useEditor();
	const { node, step } = item;
	const selected = useEditorStore(
		(state) =>
			state.selectedId === node.id &&
			isSameUse(state.selectedKey, buildStepKey(place, node.id)),
	);
	const focusId = useEditorStore((state) => state.focusId);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (focusId === node.id) {
			ref.current?.focus();
			ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
			useEditorStore.setState({ focusId: undefined });
		}
	}, [focusId, node.id]);

	const key = buildStepKey(place, node.id);
	const runNode = findRunNode(editor.shown.nodes, node.id, place);
	const status = runNode?.status;
	const staleFrom = editor.shown.stale.get(node.id);
	const isStale = staleFrom !== undefined && editor.shown.run !== undefined;
	const refusal =
		editor.check.refusal?.step_id === node.id
			? editor.check.refusal
			: undefined;
	const label = step === undefined ? node.step : stepLabel(step);
	const flow = readFlowType(item.gives);
	const Icon =
		STEP_ICONS[node.step] ??
		(item.calls === undefined ? FLOW_ICONS[flow] : FunctionSquareIcon);
	const isOpen = useIsFolded(editor.draftKey, `call:${node.id}`);
	const open = (next: boolean) =>
		useFolds.getState().setFolded(editor.draftKey, [`call:${node.id}`], next);

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.target !== event.currentTarget) {
			// Escape from one of the node's values hands the focus back to the node.
			if (event.key === "Escape" && !event.defaultPrevented)
				event.currentTarget.focus();
			return;
		}
		if (
			item.calls !== undefined &&
			(event.key === "ArrowLeft" || event.key === "ArrowRight")
		) {
			event.preventDefault();
			open(event.key === "ArrowRight");
			return;
		}
		handleNodeKeys(event, node.id, editor.edit, () => editor.form);
	};

	return (
		<div className="flex flex-col items-start animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none">
			<div className="group/node relative flex items-center gap-2.5">
				<div
					ref={ref}
					tabIndex={0}
					data-node-id={node.id}
					role="treeitem"
					aria-label={t`${label} step ${node.id}`}
					aria-selected={selected}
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
					className={cn(
						"relative flex min-h-8.5 max-w-4xl flex-wrap items-center gap-x-1.5 gap-y-1 rounded-2xl border border-border-strong bg-card py-1 ps-1 pe-2.5 shadow-xs outline-none transition duration-200 motion-reduce:transition-none",
						"focus-visible:border-brand hover:border-foreground-faint/60",
						selected &&
							"border-brand ring-3 ring-brand-soft hover:border-brand",
						isStale && "border-dashed",
						refusal !== undefined &&
							"border-destructive hover:border-destructive",
						status === "skipped" && "opacity-50",
					)}
				>
					{item.calls !== undefined && (
						<button
							type="button"
							aria-expanded={isOpen}
							aria-label={isOpen ? t`Close ${label}` : t`Open ${label}`}
							title={
								isOpen ? t`Close the function (←)` : t`Open the function (→)`
							}
							onClick={(event) => {
								event.stopPropagation();
								open(!isOpen);
							}}
							className="-me-1 grid size-4 shrink-0 place-items-center rounded-sm text-foreground-faint hover:bg-accent hover:text-foreground"
						>
							<ChevronRightIcon
								className={cn(
									"size-3.5 transition-transform duration-150 motion-reduce:transition-none",
									isOpen && "rotate-90",
								)}
							/>
						</button>
					)}
					<StepGlyph icon={Icon} flow={flow} />
					<span className="text-sm font-semibold">{label}</span>
					<StepSentence
						item={item}
						refusedParameter={readRefusedParameter(refusal)}
						refusal={refusal?.message}
					/>
					<StepId id={node.id} />
					<StepStatus
						status={status}
						isStale={isStale}
						startedAt={editor.shown.steps.get(key)?.started_at}
					/>
				</div>
				<NodeActions
					id={node.id}
					stepKey={key}
					hasOutput={hasOutput(status)}
					className="start-full top-1/2 ms-2.5 -translate-y-1/2"
				/>
			</div>
			{refusal !== undefined && (
				<div
					role="alert"
					className="ms-4 mt-1.5 grid max-w-lg gap-0.5 rounded-lg border border-destructive/45 bg-popover px-3 py-2 text-xs animate-in fade-in-0 slide-in-from-top-1 motion-reduce:animate-none"
				>
					<span className="text-sm font-semibold">{t`The check refused this step`}</span>
					<span className="text-foreground-secondary">
						<RefusalMessage message={refusal.message} />
					</span>
				</div>
			)}
			{isOpen && item.calls !== undefined && item.body !== undefined && (
				<FunctionFrame item={item} place={place} />
			)}
			<NodeOutput
				id={node.id}
				stepKey={key}
				status={status}
				isStale={isStale}
				staleFrom={staleFrom}
			/>
		</div>
	);
}

function StepSentence({
	item,
	refusedParameter,
	refusal: refusalText,
}: {
	item: ColumnStep;
	refusedParameter: string | undefined;
	refusal: string | undefined;
}) {
	const { t } = useLingui();
	const { edit } = useEditor();
	const kindWords = useKindWords();
	const { node, step } = item;
	if (step === undefined) return null;
	const input = findInputParameter(step);
	const declared = new Set(step.parameters.map((parameter) => parameter.name));
	const parts: ReactNode[] = [];
	const set =
		(parameter: WorkflowStepParameter, isInput: boolean) =>
		(value: WorkflowValue | undefined) =>
			edit(
				(form) => setArgument(form, node.id, parameter.name, value, isInput),
				`${node.id}:${parameter.name}`,
			);
	const openStep = () => useEditorStore.getState().select(node.id, "step");

	if (item.isMismatched && node.input === undefined)
		parts.push(
			<span
				key=":mismatch"
				title={t`This step takes a network, and the step above gives ${kindWords(item.takes)}. Choose what it reads.`}
				className="inline-flex h-5.5 items-center rounded-md border border-destructive/60 px-1.5 text-xs text-destructive"
			>
				{t`reads ${kindWords(item.takes)}`}
			</span>,
		);
	// Optional network targets of which a call gives one, as Save's two: a mode, then its value.
	const oneOf = step.parameters.filter(
		(parameter) =>
			parameter.is_keyword_only &&
			!parameter.is_required &&
			parameter.type.kind === "network_ref" &&
			parameter.type.is_optional,
	);
	const isOneOf = oneOf.length > 1;
	for (const [index, parameter] of step.parameters.entries()) {
		if (isOneOf && oneOf.includes(parameter)) {
			if (parameter === oneOf[0])
				parts.push(
					<OneOf
						key=":one-of"
						item={item}
						parameters={oneOf}
						refusedParameter={refusedParameter}
						onSet={(name, value) =>
							set(
								oneOf.find((held) => held.name === name) ?? parameter,
								false,
							)(value)
						}
					/>,
				);
			continue;
		}
		const isInput = index === 0 && input !== undefined;
		const value = isInput ? node.input : node.keywords?.[parameter.name];
		if (parameter.type.kind === "attribute_changes") {
			parts.push(
				<AttributeChanges
					key={parameter.name}
					item={item}
					declared={declared}
					isRefused={refusedParameter === parameter.name}
				/>,
			);
			continue;
		}
		const isShown = isInput
			? value !== undefined || parameter.type.kind !== "network"
			: value !== undefined ||
				item.calls !== undefined ||
				parameter.is_required ||
				parameter.type.kind === "enum" ||
				parameter.type.kind === "boolean" ||
				parameter.type.kind === "network_ref";
		if (!isShown) continue;
		const words = parameter.name.replaceAll("_", " ");
		parts.push(
			<span key={parameter.name} className="inline-flex items-center gap-1.5">
				{!isInput && !HIDDEN_LABELS.has(parameter.name) && (
					<span className="text-xs text-foreground-faint">{words}</span>
				)}
				{isInput &&
					value !== undefined &&
					readReference(value)?.kind === "output" && (
						<span className="text-xs text-foreground-faint">{t`from`}</span>
					)}
				<ValueControl
					type={parameter.type}
					value={value ?? undefined}
					onChange={set(parameter, isInput)}
					scope={item.scope}
					label={words}
					isRefused={refusedParameter === parameter.name}
					refusal={refusalText}
					pinsNetwork={parameter.name !== "as_new_network"}
					expressionMode={
						node.step === "workflow.add_constraint" &&
						parameter.name === "expression"
							? "constraint"
							: undefined
					}
					placeholder={
						parameter.default !== undefined && parameter.default !== null
							? String(parameter.default)
							: undefined
					}
					onOpenDetail={openStep}
				/>
			</span>,
		);
	}
	return <>{parts}</>;
}

/** One of several targets: which one, as a picker, then that one's value alone. */
function OneOf({
	item,
	parameters,
	refusedParameter,
	onSet,
}: {
	item: ColumnStep;
	parameters: WorkflowStepParameter[];
	refusedParameter: string | undefined;
	onSet: (name: string, value: WorkflowValue | undefined) => void;
}) {
	const { t } = useLingui();
	const keywords = item.node.keywords ?? {};
	const given = parameters.find(
		(parameter) => keywords[parameter.name] != null,
	);
	const [picked, setPicked] = useState(parameters[0]?.name ?? "");
	const chosen =
		given ??
		parameters.find((parameter) => parameter.name === picked) ??
		parameters[0];
	if (chosen === undefined) return null;
	const words = (name: string) => name.replaceAll("_", " ");
	return (
		<span className="inline-flex items-center gap-1">
			<Choice
				label={t`Which target`}
				shown={words(chosen.name)}
				className="bg-transparent px-0.5 text-foreground-faint"
				choices={parameters.map((parameter) => ({
					key: parameter.name,
					label: words(parameter.name),
					onSelect: () => {
						setPicked(parameter.name);
						// The call gives one target: the others go.
						for (const other of parameters)
							if (other.name !== parameter.name && keywords[other.name] != null)
								onSet(other.name, undefined);
					},
				}))}
			/>
			<ValueControl
				type={chosen.type}
				pinsNetwork={chosen.name !== "as_new_network"}
				value={keywords[chosen.name] ?? undefined}
				onChange={(value) => onSet(chosen.name, value)}
				scope={item.scope}
				label={words(chosen.name)}
				isRefused={refusedParameter === chosen.name}
			/>
		</span>
	);
}

/** The `**` changes of a Change step, each read as "add 100 to p_nom". */
function AttributeChanges({
	item,
	declared,
	isRefused,
}: {
	item: ColumnStep;
	declared: ReadonlySet<string>;
	isRefused: boolean;
}) {
	const { t } = useLingui();
	const { edit } = useEditor();
	const words = useChangeWords();
	const { node } = item;
	const changes = Object.entries(node.keywords ?? {}).filter(
		([name]) => !declared.has(name),
	);
	const write = (
		from: string | undefined,
		to: string,
		value: WorkflowValue | undefined,
	) =>
		edit((form) => {
			let next = form;
			if (from !== undefined && from !== to)
				next = setArgument(next, node.id, from, undefined, false);
			return setArgument(next, node.id, to, value, false);
		}, `${node.id}:changes:${to}`);
	const phrase = (name: string, value: WorkflowValue | null) => {
		const change = readChange(value) ?? {
			operation: "$set" as ChangeOperation,
			operand: null,
		};
		const operation = (
			<Choice
				label={t`How ${name} changes`}
				shown={words[change.operation]}
				choices={CHANGE_OPERATIONS.map((held) => ({
					key: held,
					label: words[held],
					onSelect: () => write(name, name, { [held]: change.operand }),
				}))}
			/>
		);
		const attribute = (
			<AttributeName
				name={name}
				onRename={(next) => write(name, next, value)}
			/>
		);
		const operand = (
			<ValueControl
				type={{ kind: "number", is_optional: false }}
				value={change.operand ?? undefined}
				onChange={(next) =>
					write(name, name, { [change.operation]: next ?? null })
				}
				scope={item.scope}
				label={t`${name}, by`}
				isRefused={isRefused}
			/>
		);
		const glue = (text: string) => (
			<span className="text-xs text-foreground-faint">{text}</span>
		);
		return change.operation === "$add"
			? [operation, operand, glue(t`to`), attribute]
			: change.operation === "$scale"
				? [operation, attribute, glue(t`by`), operand]
				: [operation, attribute, glue(t`to`), operand];
	};
	return (
		<>
			{changes.map(([name, value]) => (
				<span
					key={name}
					className="group/change inline-flex items-center gap-1.5"
				>
					{phrase(name, value).map((part, index) => (
						<span key={["op", "a", "b", "c"][index]} className="contents">
							{part}
						</span>
					))}
					<button
						type="button"
						aria-label={t`Remove the change of ${name}`}
						onClick={() => write(name, name, undefined)}
						className="group-data-read-only/canvas:hidden -ms-1.5 grid h-4 w-0 place-items-center overflow-hidden rounded-sm text-foreground-faint opacity-0 transition-all group-focus-within/change:ms-0 group-focus-within/change:w-4 group-focus-within/change:opacity-100 group-hover/change:ms-0 group-hover/change:w-4 group-hover/change:opacity-100 hover:text-foreground motion-reduce:transition-none"
					>
						<XIcon className="size-3" />
					</button>
				</span>
			))}
			<button
				type="button"
				aria-label={t`Change another value`}
				onClick={() => {
					const taken = new Set(Object.keys(node.keywords ?? {}));
					let name = "p_nom";
					for (let count = 2; taken.has(name); count += 1)
						name = `attribute_${count}`;
					write(undefined, name, { $set: null });
				}}
				className={cn(
					CHIP,
					EDIT_ONLY,
					"text-foreground-faint hover:bg-accent hover:text-foreground",
					isRefused &&
						changes.length === 0 &&
						"text-destructive ring-1 ring-destructive",
				)}
			>
				<PlusIcon className="size-3" />
				{changes.length === 0 && t`what changes`}
			</button>
		</>
	);
}

function AttributeName({
	name,
	onRename,
}: {
	name: string;
	onRename: (next: string) => void;
}) {
	const { t } = useLingui();
	const isReadOnly = useIsReadOnly();
	if (isReadOnly) return <span className="font-mono text-xs">{name}</span>;
	return (
		<InlineInput
			label={t`Attribute`}
			text={name}
			isCode
			isDeferred
			onText={(next) => {
				if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(next)) onRename(next);
			}}
		/>
	);
}

function StepStatus({
	status,
	isStale,
	startedAt,
}: {
	status: NodeStatus | undefined;
	isStale: boolean;
	startedAt: string | undefined;
}) {
	const { t } = useLingui();
	const words = useStatusWords();
	const elapsed = useElapsedWords();
	const now = useNow(status === "running");
	if (status === undefined) return null;
	let text: string | undefined;
	if (status === "running" && startedAt !== undefined)
		text = elapsed(now - Date.parse(startedAt));
	else if (isStale) text = t`out of date`;
	else if (status !== "succeeded" && status !== "not_started")
		text = words(status);
	return (
		<span className="ms-0.5 inline-flex items-center gap-1.5">
			<StatusDot
				status={isStale && status !== "running" ? "infeasible" : status}
			/>
			{text !== undefined && (
				<span className="text-xs text-foreground-faint tabular-nums">
					{text}
				</span>
			)}
		</span>
	);
}
