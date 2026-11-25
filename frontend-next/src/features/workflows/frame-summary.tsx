import { useLingui } from "@lingui/react/macro";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import type { ColumnFrame } from "@/features/workflows/layout";
import { StatusDot } from "@/features/workflows/status-dot";
import { listLoopPasses, readPassNumber } from "@/features/workflows/statuses";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useElapsedWords } from "@/features/workflows/use-elapsed-words";
import { useStatusWords } from "@/features/workflows/use-status-words";
import {
	formatReference,
	formatValue,
	readReference,
} from "@/features/workflows/values";
import { cn } from "@/lib/utils";

// How long a pass took: from its first step's start to its last step's end.
function readPassSpan(
	steps: ReadonlyMap<string, WorkflowRunStep>,
	prefix: string,
): number | undefined {
	let start: number | undefined;
	let end: number | undefined;
	for (const [key, step] of steps) {
		if (!key.startsWith(prefix)) continue;
		const began = Date.parse(step.started_at);
		start = start === undefined ? began : Math.min(start, began);
		if (step.finished_at !== null) {
			const ended = Date.parse(step.finished_at);
			end = end === undefined ? ended : Math.max(end, ended);
		}
	}
	return start === undefined || end === undefined ? undefined : end - start;
}

/** What a loop, a for-each or an If did in the shown run, read from its nodes and steps. */
export function FrameSummary({
	frame,
	stepKey,
}: {
	frame: ColumnFrame;
	stepKey: string;
}) {
	const { t } = useLingui();
	const { shown } = useEditor();
	const words = useStatusWords();
	const elapsed = useElapsedWords();
	const runNode = shown.nodes?.nodes.find((node) => node.step_key === stepKey);
	if (shown.run === undefined || runNode === undefined)
		return (
			<p className="text-sm text-foreground-faint">{t`It has not run in the shown run.`}</p>
		);
	const { node } = frame;
	if (node.kind === "condition") {
		const prefix = stepKey.slice(0, -node.id.length);
		const ran = frame.blocks.find((block) =>
			block.items.some((item) => {
				const status = shown.nodes?.nodes.find(
					(held) => held.step_key === `${prefix}${item.id}`,
				)?.status;
				return (
					status !== undefined &&
					status !== "skipped" &&
					status !== "not_started"
				);
			}),
		);
		return (
			<div className="grid gap-1.5 rounded-lg border bg-popover px-3 py-2.5 text-sm">
				<span className="flex items-center gap-2">
					<StatusDot status={runNode.status} />
					{ran === undefined
						? runNode.status === "succeeded"
							? t`Neither side had a step to run.`
							: words(runNode.status)
						: ran.ref.branch === "then"
							? t`The test held, so Then ran.`
							: t`The test did not hold, so Otherwise ran.`}
				</span>
			</div>
		);
	}
	const passes = listLoopPasses(shown.nodes, stepKey);
	const last = passes.at(-1);
	const isLoop = node.kind === "loop_until";
	const finished = isLoop && runNode.status === "succeeded" ? last : undefined;
	const gives = isLoop
		? readReference(
				node.body.find((held) => held.kind === "finished_when")?.value,
			)
		: undefined;
	return (
		<div className="grid gap-2">
			<span className="flex items-center gap-2 text-sm">
				<StatusDot status={runNode.status} />
				{isLoop
					? finished !== undefined
						? t`Finished on pass ${readPassNumber(finished)}.`
						: t`${words(runNode.status)} after ${passes.length} passes.`
					: t`${words(runNode.status)}: ${passes.length} items.`}
			</span>
			{isLoop && gives !== undefined && finished !== undefined && (
				<span className="text-xs text-foreground-secondary">
					{t`It gave`}{" "}
					<span className="font-mono">{formatReference(gives)}</span>{" "}
					{t`of pass ${readPassNumber(finished)}.`}
				</span>
			)}
			<table className="w-full text-xs tabular-nums">
				<thead className="text-foreground-faint">
					<tr className="border-b text-start">
						<th className="py-1 text-start font-medium">
							{isLoop ? t`Pass` : t`Item`}
						</th>
						<th className="py-1 text-start font-medium">{t`Status`}</th>
						{isLoop && (
							<th className="py-1 text-start font-medium">{t`Test`}</th>
						)}
						<th className="py-1 text-end font-medium">{t`Took`}</th>
					</tr>
				</thead>
				<tbody>
					{passes.map((pass) => {
						const number = readPassNumber(pass);
						const span = readPassSpan(shown.steps, `${stepKey}/${number}/`);
						const isFinished = pass === finished;
						return (
							<tr
								key={number}
								onClick={() =>
									useEditorStore.getState().choosePass(stepKey, number)
								}
								className={cn(
									"cursor-pointer border-b last:border-b-0 hover:bg-accent",
									isFinished && "bg-success/10 font-medium",
								)}
							>
								<td className="py-1">
									{isLoop || pass.item === null
										? number
										: formatValue(pass.item)}
								</td>
								<td className="py-1">
									<span className="inline-flex items-center gap-1.5">
										<StatusDot status={pass.status} />
										{words(pass.status)}
									</span>
								</td>
								{isLoop && (
									<td className="py-1">
										{isFinished
											? t`held`
											: pass === last && runNode.status === "running"
												? "—"
												: t`did not hold`}
									</td>
								)}
								<td className="py-1 text-end">
									{span === undefined ? "—" : elapsed(span)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}
