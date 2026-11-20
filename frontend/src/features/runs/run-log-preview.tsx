import type { useRender } from "@base-ui/react/use-render";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { type ReactElement, useLayoutEffect, useRef } from "react";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "#/ui/components/hover-card";
import { isInFlight } from "./run-format";
import { RunPill } from "./run-status";
import {
	LogLines,
	latestAttemptLines,
	runLogQueryOptions,
	useFollowRunLog,
} from "./solver-output";

const PREVIEW_LINES = 20;

// Mounted only while the card is open, so the log is read and polled only then.
function LogPreview({ id }: { id: string }) {
	const query = useInfiniteQuery(runLogQueryOptions(id));
	useFollowRunLog(query);
	const lines = latestAttemptLines(query.data?.pages ?? []).lines.slice(
		-PREVIEW_LINES,
	);
	const box = useRef<HTMLDivElement>(null);
	const last = lines.at(-1)?.seq;
	useLayoutEffect(() => {
		const element = box.current;
		if (element !== null && last !== undefined) {
			element.scrollTop = element.scrollHeight;
		}
	}, [last]);
	return (
		<div
			ref={box}
			role="log"
			aria-live="off"
			aria-label="Latest solver output"
			className="max-h-64 overflow-y-auto p-3 font-mono text-[11px] leading-relaxed"
		>
			{lines.length === 0 ? (
				<p className="italic opacity-60">Waiting for the solver to start.</p>
			) : (
				<LogLines lines={lines} />
			)}
		</div>
	);
}

// Without a focusable `render`, an in-flight run's pill is made focusable so the
// keyboard can open its preview too.
export function PreviewedRunPill({
	run,
	render,
	...props
}: Omit<useRender.ComponentProps<"span">, "children" | "render"> & {
	run: Run;
	render?: ReactElement;
}) {
	if (!isInFlight(run)) {
		return <RunPill run={run} render={render} {...props} />;
	}
	return (
		<HoverCard>
			<RunPill
				run={run}
				render={
					<HoverCardTrigger
						// biome-ignore lint/a11y/noNoninteractiveTabindex: the pill must take focus for the keyboard to open its preview.
						render={render ?? <span tabIndex={0} />}
					/>
				}
				{...props}
			/>
			<HoverCardContent align="start" className="w-[32rem] max-w-[90vw] p-0">
				<p className="border-b px-3 py-2 text-muted-foreground text-xs">
					Latest solver output
				</p>
				<LogPreview id={run.id} />
			</HoverCardContent>
		</HoverCard>
	);
}
