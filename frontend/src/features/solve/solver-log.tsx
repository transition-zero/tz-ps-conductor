import { useLingui } from "@lingui/react/macro";
import type { Run, RunLogLine } from "@tz-ps-conductor/sdk/generated/model";
import { memo, type ReactNode, type Ref, useState } from "react";
import { writeClipboard } from "@/components/data-grid/clipboard";
import { TooltipButton } from "@/components/tooltip-button";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { trackSettled } from "@/features/product-tips/track-settled";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { isInFlight } from "@/features/runs/utils";
import { useSolverLog } from "@/features/solve/use-solver-log";
import { useStickToBottom } from "@/features/solve/use-stick-to-bottom";
import { readWholeLog } from "@/features/solve/utils";
import { problemOf } from "@/lib/errors";
import { saveFile } from "@/lib/save-file";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	ArrowDownIcon,
	CopyIcon,
	DownloadIcon,
	SearchIcon,
	WrapTextIcon,
	XIcon,
} from "@/ui/icons";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

type Level = "info" | "warn" | "error";

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"];

// D669: a line's level is read from its own text, never set by hand.
function levelOf(text: string): Level {
	if (/^ERROR\b/.test(text)) return "error";
	if (/^WARN(ING)?\b/.test(text)) return "warn";
	return "info";
}

const LEVEL_TEXT: Record<Level, string> = {
	info: "text-foreground-secondary",
	warn: "text-warning-text",
	error: "bg-destructive/10 text-destructive",
};

function SolverLogMarker({ children }: { children: string }) {
	return (
		<p className="border-y border-dashed px-3 py-1 text-center text-xs text-muted-foreground italic">
			{children}
		</p>
	);
}

// Memoised: a live log polls every 2 s, and each poll would render every line again.
const SolverLogLine = memo(function SolverLogLine({
	line,
	started,
	wrap,
}: {
	line: RunLogLine;
	started: number;
	wrap: boolean;
}) {
	const { t, i18n } = useLingui();
	const seconds = Number.isNaN(started)
		? undefined
		: i18n.number(Math.max(0, (Date.parse(line.at) - started) / 1000), {
				minimumFractionDigits: 2,
				maximumFractionDigits: 2,
			});
	return (
		<li
			data-source={line.source}
			className={cn(
				"flex gap-3 px-3 py-0.75 font-mono text-xs leading-5",
				LEVEL_TEXT[levelOf(line.text)],
			)}
		>
			<span className="w-17 shrink-0 text-foreground-faint tabular-nums">
				{seconds === undefined ? "" : t`${seconds}s`}
			</span>
			<span
				className={cn(
					"min-w-0 flex-1",
					wrap
						? "wrap-anywhere whitespace-pre-wrap"
						: "truncate whitespace-pre",
					line.source === "conductor" && "italic",
				)}
			>
				{line.text}
			</span>
		</li>
	);
});

export function SolverLog({
	run,
	ref,
	variant = "card",
	actions,
}: {
	run: Run;
	ref?: Ref<HTMLDivElement>;
	variant?: "card" | "sheet";
	actions?: ReactNode;
}) {
	const { t, i18n } = useLingui();
	const sheet = variant === "sheet";
	const [wrap, setWrap] = useState(true);
	const { lines, hidden, restartedAs, loaded, complete, failed, retry } =
		useSolverLog(run.id);
	const [level, setLevel] = useState<Level | "all">("all");
	const [query, setQuery] = useState("");
	const [downloading, setDownloading] = useState(false);
	const needle = query.trim().toLowerCase();
	const visible = lines.filter(
		(line) =>
			(level === "all" || levelOf(line.text) === level) &&
			line.text.toLowerCase().includes(needle),
	);
	const { viewportRef, following, pinned, jump } = useStickToBottom(
		loaded && !complete,
		visible.at(-1)?.seq,
	);
	const started = Date.parse(run.started_at ?? "");
	const used = (
		action: UsageEvents["log_used"]["action"],
		level?: UsageEvents["log_used"]["level"],
	) =>
		trackSettled("log_used", {
			action,
			...(level && { level }),
			where: sheet ? "sheet" : "run_card",
		});

	const copy = async () => {
		const copied = await writeClipboard(
			visible.map((line) => line.text).join("\n"),
		);
		if (copied) used("copy");
		toast.add(
			copied
				? { title: t`Copied.` }
				: {
						title: t`Could not copy. Select the text instead.`,
						type: "error",
					},
		);
	};
	const download = async () => {
		setDownloading(true);
		try {
			saveFile(
				`run-${run.id}.log`,
				new Blob([await readWholeLog(run.id)], { type: "text/plain" }),
			);
			track("run_log_downloaded");
		} catch (error) {
			toast.add({
				title: problemOf(error)?.detail ?? t`Could not download the log.`,
				type: "error",
			});
		} finally {
			setDownloading(false);
		}
	};

	const emptyText = () => {
		if (lines.length > 0)
			return visible.length === 0 ? t`No lines match` : undefined;
		if (complete) return t`The solver wrote no output.`;
		if (run.status === "queued") return t`Waiting for the solver to start.`;
		return t`Waiting for output…`;
	};
	const empty = emptyText();

	return (
		<div
			ref={ref}
			data-slot="run-log"
			className={cn("flex flex-col", sheet ? "min-h-0 flex-1" : "gap-2")}
		>
			<div
				className={cn(
					"flex flex-wrap items-center justify-between gap-2",
					sheet && "shrink-0 border-b px-3 py-2",
				)}
			>
				<div className="flex items-center gap-3">
					<ToggleGroup
						aria-label={t`Level`}
						className="bg-foreground/7"
						value={[level]}
						onValueChange={([next]) => {
							if (next === undefined) return;
							setLevel(next as Level | "all");
							used(
								"level_filter",
								next === "all" ? undefined : (next as Level),
							);
						}}
					>
						<ToggleGroupItem value="all">{t`All`}</ToggleGroupItem>
						<ToggleGroupItem value="info">{t`Info`}</ToggleGroupItem>
						<ToggleGroupItem value="warn">{t`Warn`}</ToggleGroupItem>
						<ToggleGroupItem value="error">{t`Error`}</ToggleGroupItem>
					</ToggleGroup>
					{isInFlight(run) && (
						<Badge className="border-warning/30 bg-warning/10 text-warning-text">
							<RunStatusDot status="running" />
							{t`Streaming`}
						</Badge>
					)}
				</div>
				<div className="flex items-center gap-1">
					{actions}
					<InputGroup variant="filled" className="me-1 h-9 w-60 rounded-md">
						<InputGroupAddon className="ps-3 text-foreground-secondary">
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							type="search"
							value={query}
							onChange={(event) => {
								setQuery(event.target.value);
								if (event.target.value.trim() !== "") used("search");
							}}
							placeholder={sheet ? t`Search logs` : t`Search log`}
							aria-label={sheet ? t`Search logs` : t`Search log`}
							className="text-sm [&::-webkit-search-cancel-button]:hidden"
						/>
						{query !== "" && (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label={t`Clear search`}
									onClick={() => setQuery("")}
								>
									<XIcon />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					{sheet ? (
						<TooltipButton
							label={t`Wrap lines`}
							variant="ghost"
							size="icon"
							aria-pressed={wrap}
							className="aria-pressed:bg-accent aria-pressed:text-foreground"
							onClick={() => {
								setWrap(!wrap);
								used("wrap");
							}}
						>
							<WrapTextIcon />
						</TooltipButton>
					) : (
						<TooltipButton
							label={t`Copy the log`}
							variant="ghost"
							size="icon"
							disabled={visible.length === 0}
							onClick={() => void copy()}
						>
							<CopyIcon />
						</TooltipButton>
					)}
					<TooltipButton
						label={t`Download the log`}
						variant="ghost"
						size="icon"
						disabled={lines.length === 0 || downloading}
						onClick={() => void download()}
					>
						<DownloadIcon />
					</TooltipButton>
				</div>
			</div>
			{failed && lines.length > 0 && (
				<div
					className={cn(
						"flex items-center gap-2 text-xs text-destructive",
						sheet && "px-5 pt-2",
					)}
				>
					{t`Could not refresh the solver's output.`}
					<Button variant="outline" size="xs" onClick={retry}>
						{t`Try again`}
					</Button>
				</div>
			)}
			<div
				className={cn(
					"relative overflow-hidden",
					sheet ? "min-h-0 flex-1" : "rounded-md border bg-background",
				)}
			>
				<ScrollArea
					className={sheet ? "h-full" : "h-75"}
					viewportClassName={cn("py-1.5", sheet && "px-2")}
					viewportRef={viewportRef}
				>
					{failed && lines.length === 0 ? (
						<div className="flex h-72 flex-col items-center justify-center gap-2">
							<p className="text-sm font-semibold">
								{t`Could not read the solver's output.`}
							</p>
							<Button variant="outline" size="xs" onClick={retry}>
								{t`Try again`}
							</Button>
						</div>
					) : !loaded ? (
						<div className="flex flex-col gap-2.5 px-3 py-2">
							{SKELETON_ROWS.map((key) => (
								<Skeleton key={key} className="h-3 w-3/4" />
							))}
						</div>
					) : (
						<>
							{hidden && (
								<SolverLogMarker>
									{t`Earlier lines are hidden. Download the log to read all of it.`}
								</SolverLogMarker>
							)}
							{restartedAs !== undefined && (
								<SolverLogMarker>
									{t`Run restarted on a new worker (attempt ${i18n.number(restartedAs)})`}
								</SolverLogMarker>
							)}
							{empty !== undefined && (
								<p className="px-3 py-6 text-center text-sm text-muted-foreground">
									{empty}
								</p>
							)}
							<div role="log" aria-live="off" aria-label={t`Solver log`}>
								<ol>
									{visible.map((line) => (
										<SolverLogLine
											key={line.seq}
											line={line}
											started={started}
											wrap={wrap}
										/>
									))}
								</ol>
							</div>
						</>
					)}
				</ScrollArea>
				{following && !pinned && (
					<Button
						variant="outline"
						size="xs"
						className="absolute bottom-3 start-1/2 -translate-x-1/2"
						onClick={() => {
							jump();
							used("jump_to_latest");
						}}
					>
						<ArrowDownIcon />
						{t`Jump to latest`}
					</Button>
				)}
			</div>
		</div>
	);
}
