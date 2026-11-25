import { useLingui } from "@lingui/react/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepDescription } from "@tz-ps-conductor/sdk/generated/model/workflowStepDescription";
import type { WorkflowStepNode } from "@tz-ps-conductor/sdk/generated/model/workflowStepNode";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { type ReactNode, type RefObject, useMemo, useState } from "react";
import {
	FLOW_CLASSES,
	FLOW_ICONS,
	FRAME_ICONS,
	STEP_ICONS,
} from "@/features/workflows/constants";
import {
	buildFrameNode,
	buildNodeId,
	type FrameKind,
	findNode,
	getBlock,
	type IdNode,
	insertNode,
	listShown,
	type Place,
	readFinishedWhen,
	setArgument,
	setFinishedWhen,
} from "@/features/workflows/form";
import { StepGlyph } from "@/features/workflows/step-glyph";
import {
	filterSteps,
	findInputParameter,
	findStep,
	readFlowType,
	type StepMatch,
	stepLabel,
} from "@/features/workflows/steps";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useKindWords } from "@/features/workflows/use-kind-words";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { SearchIcon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { ScrollArea } from "@/ui/scroll-area";

type Entry =
	| { kind: "step"; key: string; match: StepMatch; group: string }
	| { kind: "frame"; key: string; frame: FrameKind; group: string };

function useFrameWords() {
	const { t } = useLingui();
	return {
		loop_until: {
			label: t`Loop until`,
			description: t`Runs its steps again, pass after pass, until a test holds or it reaches its pass limit.`,
		},
		for_each: {
			label: t`For each`,
			description: t`Runs its steps once for each item of a list, each pass reading the output of the one before.`,
		},
		condition: {
			label: t`If`,
			description: t`Runs one list of steps when a test holds, and another when it does not.`,
		},
	} satisfies Record<FrameKind, { label: string; description: string }>;
}

/** The list of steps to add at a place: searched, filtered to what fits, described beside it. */
export function StepBrowser({
	place,
	after,
	takes,
	inputRef,
	onDone,
}: {
	place: Place;
	// The node above the place, whose output the new step reads.
	after: string | undefined;
	takes: WorkflowStepValueType | undefined;
	inputRef: RefObject<HTMLInputElement | null>;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const { steps, edit, form } = useEditor();
	const frameWords = useFrameWords();
	const keepLowerInput = useKeepLowerInput();
	const kindWords = useKindWords();
	const [query, setQuery] = useState("");
	const [showsAll, setShowsAll] = useState(false);
	const [active, setActive] = useState(0);
	const filtering = takes !== undefined && !showsAll;
	const flowGroup = t`Flow`;
	const entries = useMemo<Entry[]>(() => {
		const groups = filterSteps(steps, query, filtering ? takes : undefined);
		const found: Entry[] = groups.flatMap((group) =>
			group.steps.map((match) => ({
				kind: "step" as const,
				key: match.step.name,
				match,
				group: group.name,
			})),
		);
		const wanted = query.trim().toLowerCase();
		for (const frame of ["loop_until", "for_each", "condition"] as const) {
			if (
				wanted === "" ||
				frameWords[frame].label.toLowerCase().includes(wanted)
			)
				found.push({ kind: "frame", key: frame, frame, group: flowGroup });
		}
		// An empty workflow almost always starts with a Load, so it comes first.
		if (form.steps.length === 0) {
			const load = found.findIndex((entry) => entry.key === "workflow.load");
			if (load > 0) found.unshift(...found.splice(load, 1));
		}
		return found;
	}, [
		steps,
		query,
		filtering,
		takes,
		frameWords,
		flowGroup,
		form.steps.length,
	]);
	const current = entries[Math.min(active, entries.length - 1)];

	const add = (entry: Entry | undefined) => {
		if (entry === undefined) return;
		let node: IdNode;
		if (entry.kind === "frame") node = buildFrameNode(form, entry.frame);
		else {
			const { step, via } = entry.match;
			node = {
				kind: "step",
				id: buildNodeId(form, step.name),
				step: step.name,
				...(via !== undefined &&
					after !== undefined && {
						input: { $output: after, attributes: [via] },
					}),
				...buildDefaults(form, step.name, isInLoopUntil(form, place)),
			};
		}
		edit((held) => {
			const added = keepLowerInput(
				insertNode(held, place, node),
				held,
				place,
				node,
				after,
			);
			// A Solve put in a loop that has no test yet gives the loop its usual test.
			if (
				node.kind === "step" &&
				node.step === "workflow.solve" &&
				place.block.owner !== null &&
				isInLoopUntil(held, place)
			) {
				const loop = findNode(added, place.block.owner);
				if (loop !== undefined && readFinishedWhen(loop)?.condition == null)
					return setFinishedWhen(added, loop.id, {
						condition: { $output: node.id, attributes: ["is_feasible"] },
						value: { $output: node.id, attributes: ["network"] },
					});
			}
			return added;
		});
		useEditorStore.setState({
			selectedId: node.id,
			focusId: node.id,
			browser: undefined,
		});
		onDone();
	};

	const move = (delta: number) =>
		setActive((held) =>
			Math.max(0, Math.min(entries.length - 1, held + delta)),
		);

	let group: string | undefined;
	const rows: ReactNode[] = [];
	entries.forEach((entry, index) => {
		if (entry.group !== group) {
			group = entry.group;
			rows.push(
				<div
					key={`group:${group}`}
					className="px-3 pt-2 pb-0.5 text-xs font-semibold tracking-wider text-foreground-faint uppercase"
				>
					{group}
				</div>,
			);
		}
		const isActive = entry === current;
		rows.push(
			<div
				key={entry.key}
				id={`step-option-${entry.key}`}
				role="option"
				aria-selected={isActive}
				tabIndex={-1}
				onMouseMove={() => setActive(index)}
				onClick={() => add(entry)}
				onKeyDown={() => undefined}
				className={cn(
					"flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm",
					isActive && "bg-brand-soft",
				)}
			>
				<EntryGlyph entry={entry} />
				<span>
					{entry.kind === "step"
						? stepLabel(entry.match.step)
						: frameWords[entry.frame].label}
				</span>
				{entry.kind === "step" && entry.match.via !== undefined && (
					<span className="ms-auto font-mono text-xs text-foreground-faint">{`.${entry.match.via}`}</span>
				)}
			</div>,
		);
	});

	return (
		<div className="grid grid-cols-5 overflow-hidden">
			<div className="col-span-2 flex min-h-0 flex-col border-e">
				<div className="flex items-center gap-2 border-b px-3 py-2.5">
					<SearchIcon className="size-4 shrink-0 text-foreground-faint" />
					<input
						ref={inputRef}
						role="combobox"
						aria-expanded
						aria-controls="step-browser-list"
						aria-activedescendant={current && `step-option-${current.key}`}
						aria-label={t`Find a step`}
						placeholder={
							filtering
								? t`Find a step that takes ${kindWords(takes)}`
								: t`Find a step`
						}
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setActive(0);
						}}
						onKeyDown={(event) => {
							if (event.key === "ArrowDown") {
								event.preventDefault();
								move(1);
							} else if (event.key === "ArrowUp") {
								event.preventDefault();
								move(-1);
							} else if (event.key === "Enter" || event.key === "Tab") {
								event.preventDefault();
								add(current);
							}
						}}
						className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-foreground-faint"
					/>
				</div>
				<ScrollArea className="h-80">
					<div
						id="step-browser-list"
						role="listbox"
						aria-label={t`Steps`}
						className="pb-2"
					>
						{rows.length > 0 ? (
							rows
						) : (
							<p className="px-3 py-6 text-center text-sm text-foreground-faint">{t`No step matches.`}</p>
						)}
					</div>
				</ScrollArea>
				{takes !== undefined && (
					<button
						type="button"
						onClick={() => setShowsAll((held) => !held)}
						className="border-t px-3 py-1.5 text-start text-xs text-foreground-faint hover:bg-accent hover:text-foreground"
					>
						{showsAll ? t`Show only the steps that fit` : t`Show every step`}
					</button>
				)}
			</div>
			<div className="col-span-3 grid content-start gap-3 p-4">
				{current === undefined ? null : current.kind === "step" ? (
					<StepDescription step={current.match.step} via={current.match.via} />
				) : (
					<>
						<div className="flex items-center gap-2">
							<EntryGlyph entry={current} />
							<b className="text-sm">{frameWords[current.frame].label}</b>
						</div>
						<p className="text-sm text-foreground-secondary">
							{frameWords[current.frame].description}
						</p>
					</>
				)}
				<div className="mt-auto flex flex-wrap items-center gap-1.5 pt-6 text-xs text-foreground-faint">
					<Kbd>{"↑↓"}</Kbd> {t`move`} <Kbd>{t`Enter`}</Kbd> {t`add`}{" "}
					<Kbd>{t`Esc`}</Kbd> {t`close`}
				</div>
			</div>
		</div>
	);
}

/**
 * The step below an inserted one, where it read the step before it by default and the new
 * one gives something else, goes on reading what it read: the insert pins it there.
 */
function useKeepLowerInput() {
	const { steps } = useEditor();
	return (
		inserted: WorkflowForm,
		before: WorkflowForm,
		place: Place,
		node: IdNode,
		after: string | undefined,
	): WorkflowForm => {
		const lower = listShown(getBlock(before, place.block))[place.index];
		if (lower?.kind !== "step" || lower.input !== undefined) return inserted;
		const wants = findInputParameter(findStep(steps, lower.step))?.type.kind;
		const gives =
			node.kind === "step"
				? findStep(steps, node.step)?.output.kind
				: "network";
		if (wants === undefined || wants === gives) return inserted;
		const read =
			after !== undefined
				? { $output: after }
				: place.block.owner !== null
					? { $loop_input: {} }
					: undefined;
		return read === undefined
			? inserted
			: setArgument(inserted, lower.id, "", read, true);
	};
}

function isInLoopUntil(form: WorkflowForm, place: Place): boolean {
	return (
		place.block.owner !== null &&
		findNode(form, place.block.owner)?.kind === "loop_until"
	);
}

/**
 * What a new step starts with: Load reads the workflow's network input, Save writes a
 * new version of it, and a Solve in a loop carries on past an infeasible pass.
 */
function buildDefaults(
	form: WorkflowForm,
	stepName: string,
	inLoop: boolean,
): Partial<WorkflowStepNode> {
	const network = form.variables.find(
		(variable) => variable.type === "NetworkRef",
	);
	if (stepName === "workflow.load" && network !== undefined)
		return { input: { $var: network.name } };
	if (stepName === "workflow.save" && network !== undefined)
		return { keywords: { as_new_version_of: { $var: network.name } } };
	if (stepName === "workflow.solve" && inLoop)
		return { keywords: { on_infeasible: "continue" } };
	return {};
}

function EntryGlyph({ entry }: { entry: Entry }) {
	if (entry.kind === "frame")
		return (
			<StepGlyph icon={FRAME_ICONS[entry.frame]} flow="neutral" size="sm" />
		);
	const flow = readFlowType(entry.match.step.output);
	return (
		<StepGlyph
			icon={STEP_ICONS[entry.match.step.name] ?? FLOW_ICONS[flow]}
			flow={flow}
			size="sm"
		/>
	);
}

function StepDescription({
	step,
	via,
}: {
	step: WorkflowStepDescription;
	via: string | undefined;
}) {
	const { t } = useLingui();
	const words = useKindWords();
	const flow = readFlowType(step.output);
	const first = step.parameters[0];
	return (
		<>
			<div className="flex items-center gap-2">
				<StepGlyph
					icon={STEP_ICONS[step.name] ?? FLOW_ICONS[flow]}
					flow={flow}
				/>
				<b className="text-sm">{stepLabel(step)}</b>
				<Badge variant="secondary">{`${step.package} · v${step.version}`}</Badge>
			</div>
			{step.description !== null && (
				<p className="text-sm text-foreground-secondary">{step.description}</p>
			)}
			<dl className="grid gap-1 text-xs">
				<div className="flex gap-3">
					<dt className="w-16 text-foreground-faint">{t`Takes`}</dt>
					<dd>{words(first?.type)}</dd>
				</div>
				<div className="flex gap-3">
					<dt className="w-16 text-foreground-faint">{t`Gives`}</dt>
					<dd className={FLOW_CLASSES[flow].text}>{words(step.output)}</dd>
				</div>
				{step.parameters.slice(1).map((parameter) => (
					<div key={parameter.name} className="flex gap-3">
						<dt className="w-16 shrink-0 truncate font-mono text-foreground-faint">
							{parameter.name}
						</dt>
						<dd>
							{words(parameter.type)}
							{!parameter.is_required && ` · ${t`optional`}`}
						</dd>
					</div>
				))}
			</dl>
			{via !== undefined && (
				<div className="grid gap-1 rounded-lg border bg-popover px-3 py-2 text-xs">
					<b className="text-sm">{t`.${via} is read for you`}</b>
					<span className="text-foreground-secondary">
						{t`This step takes ${words(first?.type)}, so it is wired to the ${via} of the step above.`}
					</span>
				</div>
			)}
		</>
	);
}
