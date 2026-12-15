import { useLingui } from "@lingui/react/macro";
import type { WorkflowRunPass } from "@tz-ps-conductor/sdk/generated/model/workflowRunPass";
import { WORKFLOW_PASSES_SHOWN } from "@/features/workflows/constants";
import {
	hasStartedPass,
	listLoopPasses,
	nodePlaceOf,
	passNumber,
	placingForm,
	shownPass,
	splitPath,
} from "@/features/workflows/run-keys";
import { useWorkflowNodeStatusLabels } from "@/features/workflows/use-workflow-node-status-labels";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { EllipsisIcon } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const BORDERS = {
	queued: "border-warning/70",
	running: "border-warning",
	succeeded: "border-success",
	failed: "border-destructive",
	cancelled: "border-foreground-faint",
	warning: "border-warning",
	faint: "border-foreground-faint",
} as const;

/** The passes of the loop at the use `path` in the shown run, as numbered circles that pick the one shown. */
export function WorkflowPassCircles({ path }: { path: string }) {
	const { t, i18n } = useLingui();
	const { form, ran, nodes, shown, isLive, drawsStatuses } =
		useWorkflowRunContext();
	const picked = useWorkflowPasses((state) =>
		state.runId === shown?.id ? state.picked : undefined,
	);
	const pick = useWorkflowPasses((state) => state.pick);
	const labels = useWorkflowNodeStatusLabels();
	const loopId = splitPath(path).id;
	if (!drawsStatuses || form === null || shown === undefined) return null;
	const loopKey = nodePlaceOf(
		placingForm(form, ran, path),
		nodes,
		path,
		picked,
	)?.key;
	if (loopKey === undefined) return null;
	const passes = listLoopPasses(nodes, loopKey);
	const newest = passes.at(-1);
	if (newest === undefined || !hasStartedPass(nodes, loopKey)) return null;
	const showing = shownPass(nodes, loopKey, picked ?? {});
	const at = passes.findIndex((pass) => passNumber(pass) === showing);
	const start = Math.max(
		0,
		Math.min(at, passes.length - WORKFLOW_PASSES_SHOWN),
	);
	const drawn = passes.slice(start, start + WORKFLOW_PASSES_SHOWN);
	const describe = (pass: WorkflowRunPass) => {
		const label = labels(
			{
				step_key: loopKey,
				step_id: loopId,
				passes: pass.passes,
				status: pass.status,
				detail: pass.detail,
			},
			undefined,
			isLive,
			null,
		);
		const number = i18n.number(passNumber(pass), { useGrouping: false });
		const item = pass.item;
		const words =
			item === null
				? t`Pass ${number} · ${label.words}`
				: t`Pass ${number} · ${typeof item === "string" ? item : JSON.stringify(item)} · ${label.words}`;
		return { label, words };
	};
	const choose = (pass: WorkflowRunPass) =>
		pick(shown.id, loopKey, passNumber(pass), passNumber(newest));
	return (
		<fieldset
			aria-label={t`Passes of ${loopId}`}
			className="flex items-center gap-1 text-xs text-foreground-secondary"
		>
			<span className="me-0.5">{t`Pass`}</span>
			{passes.length > drawn.length && (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label={t`All passes`}
							/>
						}
					>
						<EllipsisIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start" className="w-max max-w-md">
						{passes.map((pass) => (
							<DropdownMenuItem
								key={passNumber(pass)}
								onClick={() => choose(pass)}
								className="whitespace-nowrap"
							>
								{describe(pass).words}
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{drawn.map((pass) => {
				const number = passNumber(pass);
				const isShown = number === showing;
				const { label, words } = describe(pass);
				return (
					<Tooltip key={number}>
						<TooltipTrigger
							render={
								<button
									type="button"
									aria-pressed={isShown}
									onClick={() => choose(pass)}
								/>
							}
							className={cn(
								"grid size-5 place-items-center rounded-full border-2 text-xs font-medium text-foreground tabular-nums transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none motion-reduce:transition-none",
								BORDERS[label.dot],
								pass.status === "reused" && "border-dashed",
								isShown &&
									"border-brand bg-brand text-brand-foreground hover:bg-brand",
							)}
						>
							{i18n.number(number, { useGrouping: false })}
						</TooltipTrigger>
						<TooltipContent>{words}</TooltipContent>
					</Tooltip>
				);
			})}
		</fieldset>
	);
}
