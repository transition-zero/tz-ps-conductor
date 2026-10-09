import { CopyIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import type { ReactNode } from "react";
import { toast } from "sonner";
import type { Run } from "#/sdk/generated/model/run";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { StatusDot, type Tone } from "#/ui/components/status";
import {
	failureWords,
	formatClock,
	formatElapsed,
	formatMoment,
} from "./run-format";
import { Elapsed } from "./run-status";

type StepState = "done" | "current" | "pending" | "failed";

interface Step {
	label: string;
	state: StepState;
	detail?: ReactNode;
	moment?: string;
}

const TONE: Record<StepState, Tone> = {
	done: "success",
	current: "active",
	pending: "muted",
	failed: "danger",
};

function at(moment: string): Pick<Step, "detail" | "moment"> {
	return { detail: formatClock(moment), moment };
}

function outcome(run: Run): Step {
	const label =
		run.status === "failed"
			? "Failed"
			: run.status === "cancelled"
				? "Cancelled"
				: "Finished";
	const state = run.status === "failed" ? "failed" : "done";
	if (run.finished_at == null) {
		return { label, state };
	}
	const from = Date.parse(run.started_at ?? run.submitted_at);
	const seconds = (Date.parse(run.finished_at) - from) / 1_000;
	return {
		label,
		state,
		moment: run.finished_at,
		detail: `${formatClock(run.finished_at)} · ${formatElapsed(seconds)}`,
	};
}

function stepsOf(run: Run): Step[] {
	const submitted: Step = {
		label: "Submitted",
		state: "done",
		...at(run.submitted_at),
	};
	const started: Step =
		run.started_at == null
			? { label: "Started", state: "pending" }
			: { label: "Started", state: "done", ...at(run.started_at) };
	const soFar = (since: string) => (
		<>
			<Elapsed since={since} /> so far
		</>
	);
	switch (run.status) {
		case "queued":
			return [
				submitted,
				{
					label: "Queued",
					state: "current",
					detail: soFar(run.submitted_at),
				},
				started,
				{ label: "Finished", state: "pending" },
			];
		case "running":
			return [
				submitted,
				{ ...started, state: "done" },
				{
					label: "Running",
					state: "current",
					detail: soFar(run.started_at ?? run.submitted_at),
				},
				{ label: "Finished", state: "pending" },
			];
		default:
			return [
				submitted,
				run.started_at == null
					? { ...started, detail: "Did not start" }
					: started,
				outcome(run),
			];
	}
}

function Timeline({ run }: { run: Run }) {
	return (
		<ol aria-label="Timeline" className="flex flex-col">
			{stepsOf(run).map((step) => (
				<li
					key={step.label}
					aria-current={step.state === "current" ? "step" : undefined}
					className="grid grid-cols-[1rem_8rem_1fr] items-center gap-2 border-b py-2"
				>
					<StatusDot
						tone={TONE[step.state]}
						pulse={step.state === "current"}
						className={cn(
							step.state === "current" && "ring-4 ring-primary/20",
							step.state === "pending" && "bg-muted-foreground/30",
						)}
					/>
					<span
						className={cn(step.state === "pending" && "text-muted-foreground")}
					>
						{step.label}
					</span>
					<span
						className={cn(
							"tabular-nums",
							step.state === "current" && "text-muted-foreground",
							step.state === "pending" && "text-muted-foreground",
						)}
						title={
							step.moment === undefined ? undefined : formatMoment(step.moment)
						}
					>
						{step.detail}
					</span>
				</li>
			))}
		</ol>
	);
}

function sentence(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

function Failure({ run }: { run: Run }) {
	const error = run.error;
	return (
		<PageSection
			title={
				run.failure_reason == null
					? "The run failed"
					: sentence(failureWords(run.failure_reason))
			}
		>
			{error != null && error !== "" && (
				<div className="relative">
					<pre
						data-testid="run-error"
						className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-foreground p-4 pe-20 font-mono text-background text-xs leading-relaxed dark:bg-muted dark:text-foreground"
					>
						{error}
					</pre>
					<Button
						variant="secondary"
						size="xs"
						className="absolute top-2 right-2"
						onClick={() =>
							navigator.clipboard.writeText(error).then(
								() => toast.success("Copied."),
								() => toast.error("Could not copy the error."),
							)
						}
					>
						<CopyIcon data-icon="inline-start" />
						Copy
					</Button>
				</div>
			)}
		</PageSection>
	);
}

export function RunLog({ run }: { run: Run }) {
	return (
		<div className="flex max-w-4xl flex-col gap-4">
			<Timeline run={run} />
			{run.status === "failed" && <Failure run={run} />}
			<p className="rounded-lg border border-dashed px-3 py-2 text-muted-foreground text-xs italic">
				Solver output isn't captured yet. This is where the solver's log will
				appear.
			</p>
		</div>
	);
}
