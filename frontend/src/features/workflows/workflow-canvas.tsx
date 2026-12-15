import { Accessibility } from "@dnd-kit/dom";
import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { DRAG_HELP_ID } from "@/features/workflows/constants";
import { findNode, listIds, listOwners, ROOT } from "@/features/workflows/form";
import { buildColumn } from "@/features/workflows/layout";
import { stepListQueryOptions } from "@/features/workflows/steps";
import {
	isFoldedIn,
	useFoldScope,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { useWorkflowPicker } from "@/features/workflows/use-workflow-picker";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { scrollToNode } from "@/features/workflows/utils";
import { WorkflowAddGap } from "@/features/workflows/workflow-add-gap";
import { WorkflowBlock } from "@/features/workflows/workflow-block";
import { WorkflowDragAnnouncer } from "@/features/workflows/workflow-drag-announcer";
import { WorkflowDragPreview } from "@/features/workflows/workflow-drag-preview";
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
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const column = buildColumn(form, steps);
	const [focused, setFocused] = useState<string>();
	const [toFocus, setToFocus] = useState<string>();
	useEffect(() => () => useWorkflowPicker.getState().setOpenAt(undefined), []);
	const frames = JSON.stringify(
		listIds(form).filter((id) => findNode(form, id)?.kind !== "step"),
	);
	useEffect(() => {
		useWorkflowFolds
			.getState()
			.keepFolded(
				{ project, name, version, run },
				JSON.parse(frames) as string[],
			);
	}, [frames, project, name, version, run]);
	const owners =
		selected === undefined ? "[]" : JSON.stringify(listOwners(form, selected));
	useEffect(() => {
		const unfolded = JSON.parse(owners) as string[];
		if (unfolded.length > 0)
			useWorkflowFolds
				.getState()
				.setFolded({ project, name, version, run }, unfolded, false);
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
	const folds = useWorkflowFolds((state) => state.folds);
	const drawn = (id: string) =>
		listOwners(form, id)
			.filter((owner) => isFoldedIn(folds, scope, owner))
			.at(-1) ?? id;
	const held = [focused, selected].find(
		(id) => id !== undefined && findNode(form, id) !== undefined,
	);
	const stop = held === undefined ? column[0]?.id : drawn(held);
	const clear = (event?: MouseEvent) => {
		if (
			event?.target instanceof Element &&
			(!event.currentTarget.contains(event.target) ||
				event.target.closest(
					"[data-slot=scroll-area-scrollbar], [data-slot=scroll-area-corner], [data-slot=workflow-inputs]",
				))
		)
			return;
		void navigate({
			search: (prev) => ({ ...prev, step: undefined }),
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
				<div className="flex">
					<WorkflowNodeIdGutter />
					<WorkflowInputs variables={form.variables} />
				</div>
				{column.length === 0 ? (
					<WorkflowTreeStop
						value={{ id: undefined, move: setFocused, focus: setToFocus }}
					>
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
					</WorkflowTreeStop>
				) : (
					<WorkflowTreeStop
						value={{ id: stop, move: setFocused, focus: setToFocus }}
					>
						<DragDropProvider
							// Its handle attributes would give each node a second tab stop and
							// a role the tree does not have; the announcer speaks for it.
							plugins={(defaults) =>
								defaults.filter((plugin) => plugin !== Accessibility)
							}
						>
							<div
								role="tree"
								aria-label={t`Workflow steps`}
								onKeyDown={(event) => {
									// A popover's keys bubble here through the portal.
									if (
										!(event.target instanceof Node) ||
										!event.currentTarget.contains(event.target)
									)
										return;
									if (
										event.defaultPrevented ||
										event.altKey ||
										event.metaKey ||
										event.ctrlKey ||
										event.shiftKey
									)
										return;
									if (event.key === "Escape") clear();
									if (event.key !== "ArrowDown" && event.key !== "ArrowUp")
										return;
									const items = [
										...event.currentTarget.querySelectorAll<HTMLElement>(
											"[role=treeitem]",
										),
									];
									const active = document.activeElement;
									const at =
										active instanceof HTMLElement ? items.indexOf(active) : -1;
									const next = items[at + (event.key === "ArrowDown" ? 1 : -1)];
									if (at === -1 || next === undefined) return;
									event.preventDefault();
									next.focus();
								}}
								className="flex w-full flex-1 flex-col items-start"
							>
								<WorkflowBlock block={{ ref: ROOT, items: column }} />
								<DragOverlay dropAnimation={null}>
									{(source) => <WorkflowDragPreview id={String(source.id)} />}
								</DragOverlay>
							</div>
							<WorkflowDragAnnouncer />
							<p id={DRAG_HELP_ID} hidden>
								{t`Drag with the pointer to move this step. Its menu moves it from the keyboard.`}
							</p>
						</DragDropProvider>
					</WorkflowTreeStop>
				)}
			</div>
		</ScrollArea>
	);
}
