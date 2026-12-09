import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getListWorkflowVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { KeptUntil } from "@/features/workflows/kept-until";
import { findPassPlace } from "@/features/workflows/place";
import { RefusalMessage } from "@/features/workflows/refusal-message";
import { StatusDot } from "@/features/workflows/status-dot";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useStatusWords } from "@/features/workflows/use-status-words";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
	FlagTriangleRightIcon,
	ListRestartIcon,
	PlayIcon,
	SkipForwardIcon,
} from "@/ui/icons";
import { Kbd } from "@/ui/kbd";

/** Ways to run, and the runs before, any of which the canvas can show. */
export function RunsPane() {
	const { t } = useLingui();
	const { shown, startRun, project, name, column, stored } = useEditor();
	const selectedId = useEditorStore((state) => state.selectedId);
	const selectedKey = useEditorStore((state) => state.selectedKey);
	const shownRunId = useEditorStore((state) => state.shownRunId);
	const picked = useEditorStore((state) => state.passes);
	const relative = useRelativeTime();
	const words = useStatusWords();
	const versions = useQuery({
		...getListWorkflowVersionsQueryOptions(project, name),
		enabled: stored !== undefined,
	}).data?.items;
	const selected =
		selectedId === undefined
			? undefined
			: findPassPlace(
					column,
					selectedId,
					shown.nodes,
					picked,
					undefined,
					selectedKey,
				);
	const isBusy = shown.liveRun !== undefined;
	// What stopped the shown run, or the loop that ran out of passes, read from its nodes.
	const problem = shown.nodes?.nodes.find(
		(node) => node.status === "failed" || node.status === "not_converged",
	);
	const actions = [
		{
			key: "run",
			icon: PlayIcon,
			label: t`Save and run`,
			hint: <Kbd>{"⌘ ↵"}</Kbd>,
			disabled: isBusy,
			onSelect: () => startRun({}),
		},
		{
			key: "to",
			icon: FlagTriangleRightIcon,
			label:
				selected === undefined
					? t`Run to the selected step`
					: t`Run to ${selected.key}`,
			hint: <Kbd>{"⇧ ↵"}</Kbd>,
			disabled: isBusy || selected === undefined,
			onSelect: () => selected && startRun({ upTo: selected.key }),
		},
		{
			key: "from",
			icon: SkipForwardIcon,
			label:
				selected === undefined
					? t`Run from the selected step`
					: t`Run from ${selected.key}`,
			hint:
				shown.run === undefined ? undefined : (
					<span className="text-xs text-foreground-faint">
						{t`reuses ${shown.run.id.slice(0, 6)} above it`}
					</span>
				),
			disabled: isBusy || selected === undefined || shown.run === undefined,
			onSelect: () =>
				selected &&
				shown.run &&
				startRun({ fromStepKey: selected.key, fromRunId: shown.run.id }),
		},
		{
			key: "inputs",
			icon: ListRestartIcon,
			label: t`Run with other inputs…`,
			hint: undefined,
			disabled: isBusy,
			onSelect: () => startRun({ askValues: true }),
		},
	];
	return (
		<div className="grid gap-4">
			<div className="overflow-hidden rounded-lg border bg-popover">
				{actions.map((action) => (
					<button
						key={action.key}
						type="button"
						disabled={action.disabled}
						onClick={action.onSelect}
						className="flex w-full items-center gap-2 px-3 py-1.5 text-start text-sm hover:bg-accent disabled:pointer-events-none disabled:opacity-45"
					>
						<action.icon className="size-3.5 text-foreground-faint" />
						<span className="font-medium">{action.label}</span>
						<span className="ms-auto">{action.hint}</span>
					</button>
				))}
			</div>
			{shown.run !== undefined && shown.stale.size > 0 && (
				<div className="grid gap-1.5 rounded-lg border border-warning/45 bg-popover px-3 py-2.5 text-xs">
					<b className="text-sm">{t`The draft has moved on from this run`}</b>
					<span className="text-foreground-secondary">
						{t`Your edits to these steps make what follows them out of date:`}
					</span>
					<span className="flex flex-wrap gap-1">
						{[...new Set(shown.stale.values())].map((id) => (
							<button
								key={id}
								type="button"
								onClick={() =>
									useEditorStore.setState({ selectedId: id, focusId: id })
								}
								className="rounded-md border border-border-strong px-1.5 py-0.5 font-mono hover:bg-accent"
							>
								{id}
							</button>
						))}
					</span>
				</div>
			)}
			<div className="grid gap-1.5">
				<div className="flex items-center">
					<h3 className="text-xs font-semibold tracking-wider text-foreground-faint uppercase">
						{t`Earlier runs`}
					</h3>
					<span className="grow" />
					{shownRunId !== undefined && (
						<button
							type="button"
							onClick={() => useEditorStore.getState().showRun(undefined)}
							className="text-xs text-brand hover:underline"
						>
							{t`Show the newest`}
						</button>
					)}
				</div>
				{shown.runs === undefined ? null : shown.runs.length === 0 ? (
					<p className="text-sm text-foreground-faint">{t`No run yet. Save and run to see outputs on the canvas.`}</p>
				) : (
					<ul className="grid">
						{shown.runs.map((run) => {
							const version = versions?.find(
								(held) => held.version_id === run.workflow_version_id,
							);
							const number = version?.version_number;
							const isShown = run.id === shown.run?.id;
							const isEarlier =
								version !== undefined &&
								number !== undefined &&
								version.version_id !== stored?.version.version_id;
							return (
								<li key={run.id} className="group/run relative">
									{isEarlier && (
										<button
											type="button"
											onClick={() => {
												useEditorStore.getState().showRun(run.id);
												useEditorStore.setState({
													viewing: { versionId: version.version_id, number },
												});
											}}
											className="absolute end-16 top-1 hidden rounded-md border border-border-strong bg-popover px-1.5 py-0.5 text-xs text-foreground-secondary group-focus-within/run:block group-hover/run:block hover:text-foreground"
										>
											{t`Open v${number}`}
										</button>
									)}
									<button
										type="button"
										aria-pressed={isShown}
										onClick={() => useEditorStore.getState().showRun(run.id)}
										className={cn(
											"flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-start text-sm tabular-nums hover:bg-accent",
											isShown && "bg-brand-soft hover:bg-brand-soft",
										)}
									>
										<StatusDot status={run.status} />
										<span className="font-mono text-xs">
											{run.id.slice(0, 6)}
										</span>
										<span className="truncate text-xs text-foreground-secondary">
											{number === undefined ? "" : t`v${number} · `}
											{run.note?.startsWith("after ")
												? t`to ${run.note.slice(6).replaceAll("'", "")}`
												: words(run.status)}
										</span>
										<span className="ms-auto shrink-0 text-xs text-foreground-faint">
											{relative(run.submitted_at)}
										</span>
									</button>
									{isShown && <KeptUntil run={run} />}
									{isShown && problem !== undefined && (
										<p className="mx-2 mb-1.5 rounded-md border border-destructive/40 bg-popover px-2 py-1 text-xs text-foreground-secondary">
											<span className="font-mono">{problem.step_key}</span>
											{` ${words(problem.status)}`}
											{problem.detail !== null && (
												<>
													{": "}
													<RefusalMessage message={problem.detail} />
												</>
											)}
										</p>
									)}
								</li>
							);
						})}
					</ul>
				)}
				<p className="text-xs text-foreground-faint">
					{t`Pick a run to see its statuses and outputs on the canvas.`}
				</p>
			</div>
		</div>
	);
}
