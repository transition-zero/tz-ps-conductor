import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
import { FRAME_ICONS, STEP_ICONS } from "@/features/workflows/constants";
import {
	type Gap,
	type NameClash,
	resolveGap,
} from "@/features/workflows/form";
import {
	insertCall,
	insertNewFunction,
	listCallableFunctions,
} from "@/features/workflows/functions";
import { joinPath } from "@/features/workflows/run-keys";
import { describeSignature } from "@/features/workflows/scope";
import {
	type Blocked,
	insertFrame,
	insertStep,
	listPickerSteps,
	type PickerEntry,
	stepLabel,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useFrameWords } from "@/features/workflows/use-frame-words";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	useFoldScope,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { stepTone } from "@/features/workflows/utils";
import { WorkflowStepIcon } from "@/features/workflows/workflow-step-icon";
import { WorkflowStepSummary } from "@/features/workflows/workflow-step-summary";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import {
	Command,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/ui/command";
import {
	BoxIcon,
	ChevronRightIcon,
	FunctionSquareIcon,
	PlusIcon,
} from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const GROUP_CLASS =
	"mb-0 **:[[cmdk-group-heading]]:pt-2.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:tracking-wider **:[[cmdk-group-heading]]:text-foreground-secondary **:[[cmdk-group-heading]]:uppercase";

function entryValue(entry: PickerEntry): string {
	if (entry.kind === "step") return entry.step.name;
	if (entry.kind === "frame") return `frame:${entry.frame}`;
	if (entry.kind === "function") return `function:${entry.fn.name}`;
	return "new-function";
}

function WorkflowStepPickerLabel({ entry }: { entry: PickerEntry }) {
	const { t } = useLingui();
	const words = useFrameWords();
	if (entry.kind === "function" || entry.kind === "new-function")
		return (
			<>
				<WorkflowStepIcon
					tone="info"
					icon={entry.kind === "function" ? FunctionSquareIcon : PlusIcon}
					className="size-5"
				/>
				<span className="truncate">
					{entry.kind === "function" ? entry.fn.name : t`New function`}
				</span>
			</>
		);
	if (entry.kind === "frame")
		return (
			<>
				<WorkflowStepIcon
					tone="node"
					icon={FRAME_ICONS[entry.frame]}
					className="size-5"
				/>
				<span className="truncate">{words.entries[entry.frame]}</span>
			</>
		);
	return (
		<>
			<WorkflowStepIcon
				tone={stepTone(entry.step.name, entry.step.group)}
				icon={STEP_ICONS.get(entry.step.name) ?? BoxIcon}
				className="size-5"
			/>
			<span className="truncate">{stepLabel(entry.step)}</span>
		</>
	);
}

function WorkflowStepPickerRow({
	entry,
	onSelect,
}: {
	entry: PickerEntry;
	onSelect: () => void;
}) {
	return (
		<CommandItem
			value={entryValue(entry)}
			onSelect={onSelect}
			className="h-8 gap-2 rounded-md px-2 text-sm [&>svg:last-child]:hidden"
		>
			<WorkflowStepPickerLabel entry={entry} />
		</CommandItem>
	);
}

/**
 * The catalog's steps to add at `gap`: searched on the left, the highlighted one
 * described on the right. `onDone` gets no id when the gap is gone from the form.
 * `prefix` is the path of the calls around the gap, so the added step is selected in
 * the use it was added in.
 */
export function WorkflowStepPicker({
	gap,
	prefix = "",
	onDone,
}: {
	gap: Gap;
	prefix?: string;
	onDone: (id?: string) => void;
}) {
	const { t } = useLingui();
	const { form, edit } = useWorkflowEditing();
	const navigate = routeApi.useNavigate();
	const catalog = useQuery(stepListQueryOptions());
	const steps = catalog.data?.items ?? [];
	const words = useFrameWords();
	const signatures = useFunctionSignatures();
	const scope = useFoldScope();
	const [query, setQuery] = useState("");
	const inside = gap.block.function;
	const functions = {
		callable:
			form === null
				? []
				: listCallableFunctions(form, inside).map((fn) => ({
						fn,
						signature: describeSignature(form, fn.name, signatures),
					})),
		...(inside === undefined
			? { newLabel: t`New function` }
			: { isInFunction: true as const }),
	};
	const list = (text: string) =>
		listPickerSteps(
			steps,
			text,
			form?.steps.length === 0,
			words.entries,
			functions,
		);
	const labelOf = (entry: PickerEntry) => {
		if (entry.kind === "step") return stepLabel(entry.step);
		if (entry.kind === "frame") return words.labels[entry.frame];
		if (entry.kind === "function") return entry.fn.name;
		return t`New function`;
	};
	const { groups, unaddable, barred } = list(query);
	const entries = groups.flatMap((group) => group.entries);
	const first = entries[0];
	const [highlighted, setHighlighted] = useState(
		first === undefined ? "" : entryValue(first),
	);
	const shown =
		entries.find((entry) => entryValue(entry) === highlighted) ?? first;
	const add = (entry: PickerEntry) => {
		let id: string | undefined;
		let blocked: Blocked | undefined;
		let clash: NameClash | undefined;
		let isGone = false;
		edit((current) => {
			const place = resolveGap(current, gap);
			if (place === undefined) {
				isGone = true;
				return current;
			}
			let inserted:
				| ReturnType<typeof insertStep>
				| ReturnType<typeof insertFrame>
				| ReturnType<typeof insertCall>
				| ReturnType<typeof insertNewFunction>;
			if (entry.kind === "step")
				inserted = insertStep(current, steps, place, entry.step, signatures);
			else if (entry.kind === "frame")
				inserted = insertFrame(current, steps, place, entry.frame, signatures);
			else if (entry.kind === "function")
				inserted = insertCall(current, steps, place, entry.fn.name, signatures);
			else inserted = insertNewFunction(current, steps, place, signatures);
			if ("blockedBy" in inserted) {
				blocked = inserted;
				return current;
			}
			if ("clash" in inserted) {
				clash = inserted.clash;
				return current;
			}
			id = inserted.id;
			return inserted.form;
		});
		if (clash !== undefined) {
			const label = labelOf(entry);
			const { name, holder } = clash;
			const needs =
				entry.kind === "function" || entry.kind === "new-function"
					? t`a call`
					: t`a loop`;
			let title = t`${label} cannot be added: in the generated code, ${needs} needs the name ${name}, which the workflow holds.`;
			if (holder.kind === "input") {
				const input = holder.name;
				title = t`${label} cannot be added: in the generated code, ${needs} needs the name ${name}, which the input ${input} holds.`;
			}
			if (holder.kind === "node") {
				const node = holder.id;
				title = t`${label} cannot be added: in the generated code, ${needs} needs the name ${name}, which ${node} holds.`;
			}
			if (holder.kind === "function") {
				const held = holder.name;
				title = t`${label} cannot be added: in the generated code, ${needs} needs the name ${name}, which the function ${held} holds.`;
			}
			if (holder.kind === "parameter") {
				const parameter = holder.name;
				const held = holder.function;
				title = t`${label} cannot be added: in the generated code, ${needs} needs the name ${name}, which the parameter ${parameter} of the function ${held} holds.`;
			}
			toast.add({ title, type: "error" });
			return;
		}
		if (blocked !== undefined) {
			const label = labelOf(entry);
			const frame = blocked.blockedBy;
			const reasons: Record<Blocked["reason"], string> = {
				reads: t`${label} cannot go here: the first step of ${frame} would read what it gives.`,
				carries: t`${label} cannot go here: ${frame} would start from what it gives, and its passes give something else.`,
				branches: t`${label} cannot go here: the branches of ${frame} would give different types.`,
				follows: t`${label} cannot go here: a step that reads ${frame} would read what it gives.`,
			};
			toast.add({ title: reasons[blocked.reason], type: "error" });
			return;
		}
		if (isGone) onDone();
		if (id === undefined) return;
		const added = id;
		if (entry.kind === "new-function")
			useWorkflowFolds
				.getState()
				.setOpen(scope, [joinPath(prefix, added)], true);
		void navigate({
			search: (prev) => ({
				...prev,
				step: joinPath(prefix, added),
				function: undefined,
			}),
			replace: true,
		});
		onDone(added);
	};
	return (
		<div className="grid grid-cols-5">
			<div className="col-span-2 flex min-w-0 flex-col border-e">
				<Command
					shouldFilter={false}
					value={highlighted}
					onValueChange={setHighlighted}
				>
					<CommandInput
						placeholder={t`Find a step`}
						aria-label={t`Find a step`}
						value={query}
						onValueChange={(next) => {
							setQuery(next);
							const top = list(next).groups[0]?.entries[0];
							setHighlighted(top === undefined ? "" : entryValue(top));
						}}
						className="text-sm"
					/>
					{!catalog.isError && (
						<div className="flex h-80 min-h-0 flex-col">
							<CommandList className="px-1.5 pb-1.5">
								{catalog.isPending ? (
									<p className="px-2 py-6 text-center text-sm text-foreground-faint">{t`Loading steps…`}</p>
								) : (
									groups.length === 0 &&
									unaddable.length === 0 &&
									barred.length === 0 && (
										<p className="px-2 py-6 text-center text-sm text-foreground-faint">{t`No step matches.`}</p>
									)
								)}
								{groups.map((group) => (
									<CommandGroup
										key={
											group.isFlow
												? "flow"
												: group.isFunctions
													? "functions"
													: (group.name ?? "")
										}
										heading={
											group.isFlow
												? t`Flow`
												: group.isFunctions
													? t`Functions`
													: (group.name ?? t`Other`)
										}
										className={GROUP_CLASS}
									>
										{group.entries.map((entry) => (
											<WorkflowStepPickerRow
												key={entryValue(entry)}
												entry={entry}
												onSelect={() => add(entry)}
											/>
										))}
									</CommandGroup>
								))}
							</CommandList>
						</div>
					)}
				</Command>
				{catalog.isError && (
					<ReadFailed
						title={t`Could not read the steps.`}
						error={catalog.error}
						onRetry={() => void catalog.refetch()}
						className="h-80 px-3.5 py-6"
					/>
				)}
				{unaddable.length + barred.length > 0 && (
					<Collapsible className="border-t px-2 py-1.5">
						<CollapsibleTrigger className="group/more flex w-full cursor-pointer items-center gap-1 rounded-md px-1 py-1 text-start text-sm text-foreground-secondary hover:text-foreground">
							<ChevronRightIcon className="size-3.5 transition-transform group-data-panel-open/more:rotate-90" />
							{plural(unaddable.length + barred.length, {
								one: "# more this editor cannot add",
								other: "# more this editor cannot add",
							})}
						</CollapsibleTrigger>
						<CollapsibleContent>
							{unaddable.length > 0 && (
								<p className="px-1 pt-1 pb-0.5 text-xs text-foreground-faint">
									{t`This editor has no control for some of their values.`}
								</p>
							)}
							<ul>
								{barred.map((step) => (
									<li key={step.name} className="px-2 py-1 text-sm opacity-50">
										<span className="flex h-6 items-center gap-2">
											<WorkflowStepPickerLabel entry={{ kind: "step", step }} />
										</span>
										<span className="block text-xs">
											{t`Load the network in the workflow and pass it in as a Network parameter.`}
										</span>
									</li>
								))}
								{unaddable.map((step) => (
									<li
										key={step.name}
										className="flex h-8 items-center gap-2 px-2 text-sm opacity-50"
									>
										<WorkflowStepPickerLabel entry={{ kind: "step", step }} />
									</li>
								))}
							</ul>
						</CollapsibleContent>
					</Collapsible>
				)}
			</div>
			<div className="col-span-3 flex min-w-0 flex-col gap-3 p-4">
				{shown !== undefined && <WorkflowStepSummary entry={shown} />}
				<div className="mt-auto flex flex-wrap items-center gap-1.5 text-sm text-foreground-secondary">
					<Kbd>{t`↑↓`}</Kbd>
					{t`move`}
					<Kbd className="ms-2">{t`Enter`}</Kbd>
					{t`add`}
					<Kbd className="ms-2">{t`Esc`}</Kbd>
					{t`close`}
				</div>
			</div>
		</div>
	);
}
