import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { type MouseEvent, useEffect, useState } from "react";
import { findNode } from "@/features/workflows/form";
import { buildColumn } from "@/features/workflows/layout";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { WorkflowTreeStop } from "@/features/workflows/use-workflow-selection";
import { scrollToNode } from "@/features/workflows/utils";
import { WorkflowBlock } from "@/features/workflows/workflow-block";
import { WorkflowInputs } from "@/features/workflows/workflow-inputs";
import { WorkflowNodeIdGutter } from "@/features/workflows/workflow-node-id-gutter";
import { ScrollArea } from "@/ui/scroll-area";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function WorkflowCanvas({ form }: { form: WorkflowForm }) {
	const { t } = useLingui();
	const navigate = routeApi.useNavigate();
	const selected = routeApi.useSearch({ select: (search) => search.step });
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const column = buildColumn(form, steps);
	const [focused, setFocused] = useState<string>();
	useEffect(() => {
		if (selected !== undefined) scrollToNode(selected);
	}, [selected]);
	const holds = (id: string | undefined) =>
		id !== undefined && findNode(form, id) !== undefined;
	const stop = [focused, selected].find(holds) ?? column[0]?.id;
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
					<div className="flex items-center gap-4">
						<WorkflowNodeIdGutter />
						<span aria-hidden className="block h-10 w-0.5 bg-brand/40" />
						<span className="text-sm text-foreground-faint">{t`Add the first step.`}</span>
					</div>
				) : (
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
							if (event.key === "Escape") clear();
							if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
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
						<WorkflowTreeStop value={{ id: stop, move: setFocused }}>
							<WorkflowBlock items={column} />
						</WorkflowTreeStop>
					</div>
				)}
			</div>
		</ScrollArea>
	);
}
