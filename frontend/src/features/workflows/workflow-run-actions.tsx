import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import { shortId } from "@/features/runs/utils";
import { labelOfKey } from "@/features/workflows/run-keys";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { useWorkflowRunTarget } from "@/features/workflows/use-workflow-run-target";
import { Button } from "@/ui/button";
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
} from "@/ui/dropdown-menu";
import { ArrowRightToLineIcon, ListIcon, PlayIcon } from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

interface Action {
	key: string;
	icon: ReactNode;
	label: string;
	aside?: ReactNode;
	disabled?: boolean;
	reason?: string;
	onClick: () => void;
}

/**
 * The ways to run the workflow: Save and run, to or from the selected step, and with
 * other inputs, as Run ▾'s menu items or as the Runs tab's list.
 */
export function WorkflowRunActions({
	as,
	disabled = false,
}: {
	as: "menu" | "list";
	disabled?: boolean;
}) {
	const { t } = useLingui();
	const selected = routeApi.useSearch({ select: (search) => search.step });
	const { form } = useWorkflowRunContext();
	const { start } = useStartWorkflowRun();
	const { key, from, fromRunId, isUnstored } = useWorkflowRunTarget(selected);
	const runFrom = fromRunId === undefined ? undefined : shortId(fromRunId);
	const target = key === undefined ? undefined : labelOfKey(key);
	const kbd = (text: string) =>
		as === "menu" ? (
			<DropdownMenuShortcut className="tracking-normal">
				<Kbd>{text}</Kbd>
			</DropdownMenuShortcut>
		) : (
			<Kbd className="ms-auto">{text}</Kbd>
		);
	const actions: Action[] = [
		{
			key: "save-and-run",
			icon: <PlayIcon />,
			label: t`Save and run`,
			aside: kbd(ON_MAC ? t`⌘↵` : t`Ctrl+Enter`),
			onClick: () => start({}),
		},
		...(form === null
			? []
			: [
					{
						key: "to",
						icon: <PlayIcon className="size-3" />,
						label:
							target === undefined
								? t`Run to the selected step`
								: t`Run to ${target}`,
						aside: kbd(ON_MAC ? t`⇧↵` : t`Shift+Enter`),
						disabled: key === undefined,
						onClick: () => {
							if (key !== undefined) start({ upTo: key });
						},
					},
					{
						key: "from",
						icon: <ArrowRightToLineIcon />,
						label:
							target === undefined
								? t`Run from the selected step`
								: t`Run from ${target}`,
						aside: runFrom !== undefined && (
							<span className="ms-auto ps-3 text-muted-foreground">
								{t`reuses run ${runFrom} above it`}
							</span>
						),
						disabled: from === undefined,
						reason: isUnstored
							? t`This run was not made from a saved version, so it cannot be run from.`
							: undefined,
						onClick: () => {
							if (from !== undefined) start({ from });
						},
					},
				]),
		{
			key: "inputs",
			icon: <ListIcon />,
			label: t`Run with other inputs…`,
			onClick: () => start({ askValues: true }),
		},
	];
	if (as === "menu")
		return actions.map((action) => (
			<WorkflowRunActionsItem key={action.key} action={action} />
		));
	return (
		<div className="grid rounded-xl border p-1">
			{actions.map((action) => (
				<Tooltip key={action.key} disabled={action.reason === undefined}>
					<TooltipTrigger
						render={
							<Button
								variant="ghost"
								disabled={disabled || action.disabled}
								focusableWhenDisabled={action.reason !== undefined}
								onClick={action.onClick}
								className="h-auto min-h-9 justify-start px-3 py-1.5 text-start font-normal whitespace-normal aria-disabled:opacity-50"
							/>
						}
					>
						{action.icon}
						{action.label}
						{action.aside}
					</TooltipTrigger>
					<TooltipContent>{action.reason}</TooltipContent>
				</Tooltip>
			))}
		</div>
	);
}

function WorkflowRunActionsItem({ action }: { action: Action }) {
	return (
		<>
			{action.key === "inputs" && <DropdownMenuSeparator />}
			<DropdownMenuItem
				disabled={action.disabled}
				onClick={action.onClick}
				className="whitespace-nowrap"
			>
				{action.icon}
				{action.label}
				{action.aside}
			</DropdownMenuItem>
		</>
	);
}
