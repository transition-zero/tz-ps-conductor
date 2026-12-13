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
import { joinPath } from "@/features/workflows/run-keys";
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
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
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
import { BoxIcon, ChevronRightIcon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const GROUP_CLASS =
	"mb-0 **:[[cmdk-group-heading]]:pt-2.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:tracking-wider **:[[cmdk-group-heading]]:text-foreground-secondary **:[[cmdk-group-heading]]:uppercase";

const entryValue = (entry: PickerEntry) =>
	entry.kind === "step" ? entry.step.name : `frame:${entry.frame}`;

function WorkflowStepPickerLabel({ entry }: { entry: PickerEntry }) {
	const words = useFrameWords();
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
	const [query, setQuery] = useState("");
	const list = (text: string) =>
		listPickerSteps(steps, text, form?.steps.length === 0, words.entries);
	const { groups, unaddable } = list(query);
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
			const inserted =
				entry.kind === "step"
					? insertStep(current, steps, place, entry.step)
					: insertFrame(current, steps, place, entry.frame);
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
			const label =
				entry.kind === "step"
					? stepLabel(entry.step)
					: words.labels[entry.frame];
			const { name, holder } = clash;
			let title = t`${label} cannot be added: in the generated code, a loop needs the name ${name}, which the workflow holds.`;
			if (holder.kind === "input") {
				const input = holder.name;
				title = t`${label} cannot be added: in the generated code, a loop needs the name ${name}, which the input ${input} holds.`;
			}
			if (holder.kind === "node") {
				const node = holder.id;
				title = t`${label} cannot be added: in the generated code, a loop needs the name ${name}, which ${node} holds.`;
			}
			if (holder.kind === "function") {
				const held = holder.name;
				title = t`${label} cannot be added: in the generated code, a loop needs the name ${name}, which the function ${held} holds.`;
			}
			toast.add({ title, type: "error" });
			return;
		}
		if (blocked !== undefined) {
			const label =
				entry.kind === "step"
					? stepLabel(entry.step)
					: words.labels[entry.frame];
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
									unaddable.length === 0 && (
										<p className="px-2 py-6 text-center text-sm text-foreground-faint">{t`No step matches.`}</p>
									)
								)}
								{groups.map((group) => (
									<CommandGroup
										key={group.isFlow ? "flow" : (group.name ?? "")}
										heading={group.isFlow ? t`Flow` : (group.name ?? t`Other`)}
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
				{unaddable.length > 0 && (
					<Collapsible className="border-t px-2 py-1.5">
						<CollapsibleTrigger className="group/more flex w-full cursor-pointer items-center gap-1 rounded-md px-1 py-1 text-start text-sm text-foreground-secondary hover:text-foreground">
							<ChevronRightIcon className="size-3.5 transition-transform group-data-panel-open/more:rotate-90" />
							{plural(unaddable.length, {
								one: "# more this editor cannot add",
								other: "# more this editor cannot add",
							})}
						</CollapsibleTrigger>
						<CollapsibleContent>
							<p className="px-1 pt-1 pb-0.5 text-xs text-foreground-faint">
								{t`This editor has no control for some of their values.`}
							</p>
							<ul>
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
