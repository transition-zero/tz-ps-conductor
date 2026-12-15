import { Accessibility } from "@dnd-kit/dom";
import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { DRAG_HELP_ID } from "@/features/workflows/constants";
import { functionOf, ROOT } from "@/features/workflows/form";
import { readFunctions } from "@/features/workflows/functions";
import {
	buildColumn,
	buildFunctionColumn,
	listFoldable,
} from "@/features/workflows/layout";
import { isUse, listPathOwners } from "@/features/workflows/run-keys";
import { stepListQueryOptions } from "@/features/workflows/steps";
import {
	openEntry,
	unfoldOwners,
	useDrawnPath,
	useFoldScope,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { useWorkflowPicker } from "@/features/workflows/use-workflow-picker";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { moveInTree, scrollToNode } from "@/features/workflows/utils";
import { WorkflowAddGap } from "@/features/workflows/workflow-add-gap";
import { WorkflowBlock } from "@/features/workflows/workflow-block";
import { WorkflowDragAnnouncer } from "@/features/workflows/workflow-drag-announcer";
import { WorkflowDragPreview } from "@/features/workflows/workflow-drag-preview";
import { WorkflowFunctionFrame } from "@/features/workflows/workflow-function-frame";
import { WorkflowFunctionsStrip } from "@/features/workflows/workflow-functions-strip";
import { WorkflowInputs } from "@/features/workflows/workflow-inputs";
import { WorkflowNodeIdGutter } from "@/features/workflows/workflow-node-id-gutter";
import { ScrollArea } from "@/ui/scroll-area";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function WorkflowCanvas({ form }: { form: WorkflowForm }) {
	const { t } = useLingui();
	const navigate = routeApi.useNavigate();
	const scope = useFoldScope();
	const { project, name, version, run } = scope;
	const selected = routeApi.useSearch({ select: (search) => search.step });
	const selectedFunction = routeApi.useSearch({
		select: (search) => search.function,
	});
	const problems = useWorkflowProblemsContext()?.problems;
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const column = buildColumn(form, steps);
	const [focused, setFocused] = useState<string>();
	const [toFocus, setToFocus] = useState<string>();
	useEffect(() => () => useWorkflowPicker.getState().setOpenAt(undefined), []);
	const foldable = [
		...listFoldable(column),
		...readFunctions(form).flatMap((fn) =>
			listFoldable(buildFunctionColumn(form, fn.name, steps).items),
		),
	];
	const drawnEntries = JSON.stringify(
		foldable.map((each) => (each.isCall ? openEntry(each.path) : each.path)),
	);
	useEffect(() => {
		useWorkflowFolds
			.getState()
			.keepFolded(
				{ project, name, version, run },
				JSON.parse(drawnEntries) as string[],
			);
	}, [drawnEntries, project, name, version, run]);
	const owners =
		selected === undefined
			? "[]"
			: JSON.stringify(listPathOwners(form, selected));
	useEffect(() => {
		const around = JSON.parse(owners) as { path: string; isCall: boolean }[];
		if (around.length > 0)
			unfoldOwners({ project, name, version, run }, around);
	}, [owners, project, name, version, run]);
	// A selected node inside a folded frame is drawn only once the frame unfolds.
	const toScroll = useRef<string>(undefined);
	useEffect(() => {
		toScroll.current = selected;
	}, [selected]);
	useEffect(() => {
		if (toScroll.current !== undefined && scrollToNode(toScroll.current))
			toScroll.current = undefined;
	});
	useEffect(() => {
		if (toFocus === undefined) return;
		const node = document.querySelector<HTMLElement>(
			`[data-workflow-node="${CSS.escape(toFocus)}"]`,
		);
		if (node === null) return;
		setFocused(toFocus);
		setToFocus(undefined);
		node.focus();
	});
	const drawn = useDrawnPath(form);
	const held = [focused, selected].find(
		(path) => path !== undefined && isUse(form, path),
	);
	const stop = held === undefined ? column[0]?.path : drawn(held);
	const framed = readFunctions(form)
		.map((fn) => fn.name)
		.filter(
			(name) =>
				name === selectedFunction ||
				(selected !== undefined &&
					functionOf(form, selected.split("/")[0] ?? selected) === name) ||
				problems?.some((problem) => problem.functionName === name),
		);
	const clear = (event?: MouseEvent) => {
		if (
			event?.target instanceof Element &&
			(!event.currentTarget.contains(event.target) ||
				event.target.closest(
					"[data-slot=scroll-area-scrollbar], [data-slot=scroll-area-corner], [data-slot=workflow-inputs], [data-slot=workflow-functions], [data-slot=workflow-function-frame]",
				))
		)
			return;
		void navigate({
			search: (prev) => ({ ...prev, step: undefined, function: undefined }),
			replace: true,
		});
	};
	return (
		<ScrollArea
			orientation="both"
			className="size-full canvas-dots"
			onClick={clear}
		>
			<div className="flex min-h-full min-w-fit flex-col items-start p-6">
				<WorkflowTreeStop
					value={{
						id: column.length === 0 ? undefined : stop,
						move: setFocused,
						focus: setToFocus,
					}}
				>
					<DragDropProvider
						// Its handle attributes would give each node a second tab stop and
						// a role the tree does not have; the announcer speaks for it.
						plugins={(defaults) =>
							defaults.filter((plugin) => plugin !== Accessibility)
						}
					>
						<div className="flex">
							<WorkflowNodeIdGutter />
							<WorkflowInputs variables={form.variables} />
						</div>
						<div className="flex">
							<WorkflowNodeIdGutter />
							<WorkflowFunctionsStrip form={form} />
						</div>
						{framed.map((name) => (
							<div key={name} className="flex w-full">
								<WorkflowNodeIdGutter />
								<WorkflowFunctionFrame name={name} />
							</div>
						))}
						{column.length === 0 ? (
							<div className="flex w-full">
								<WorkflowNodeIdGutter />
								<WorkflowAddGap
									gap={{ block: ROOT, after: null }}
									label={t`Add the first step`}
									isEnd
									isTabStop
								>
									<span
										aria-hidden
										className="ms-10 self-end text-sm text-foreground-faint"
									>{t`Add the first step.`}</span>
								</WorkflowAddGap>
							</div>
						) : (
							<div
								role="tree"
								aria-label={t`Workflow steps`}
								onKeyDown={(event) => moveInTree(event, () => clear())}
								className="flex w-full flex-1 flex-col items-start"
							>
								<WorkflowBlock
									block={{ ref: ROOT, prefix: "", items: column }}
								/>
							</div>
						)}
						{(column.length > 0 || framed.length > 0) && (
							<>
								<DragOverlay dropAnimation={null}>
									{(source) => <WorkflowDragPreview path={String(source.id)} />}
								</DragOverlay>
								<WorkflowDragAnnouncer />
								<p id={DRAG_HELP_ID} hidden>
									{t`Drag with the pointer to move this step. Its menu moves it from the keyboard.`}
								</p>
							</>
						)}
					</DragDropProvider>
				</WorkflowTreeStop>
			</div>
		</ScrollArea>
	);
}
