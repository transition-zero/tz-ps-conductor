import { useLingui } from "@lingui/react/macro";
import type { Run, RunLogLine } from "@tz-ps-conductor/sdk/generated/model";
import { getRunLog } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	type Ref,
	type RefCallback,
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { writeClipboard } from "@/components/data-grid/clipboard";
import { TooltipButton } from "@/components/tooltip-button";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { isInFlight } from "@/features/runs/utils";
import { useSolverLog } from "@/features/solve/use-solver-log";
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

const DOWNLOAD_PAGE = 10_000;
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

async function readWholeLog(id: string): Promise<string> {
	const texts: string[] = [];
	let after = 0;
	let read: number;
	do {
		const page = await getRunLog(id, { after, limit: DOWNLOAD_PAGE });
		texts.push(...page.lines.map((line) => line.text));
		after = page.next_after ?? after;
		read = page.lines.length;
	} while (read === DOWNLOAD_PAGE);
	return texts.join("\n");
}

function useStickToBottom(live: boolean, last: number | undefined) {
	const viewport = useRef<HTMLDivElement | null>(null);
	const [pinned, setPinned] = useState(true);
	const viewportRef: RefCallback<HTMLDivElement> = useCallback((element) => {
		viewport.current = element;
		if (element === null) return;
		const onScroll = () =>
			setPinned(
				element.scrollHeight - element.scrollTop - element.clientHeight < 4,
			);
		element.addEventListener("scroll", onScroll);
		return () => element.removeEventListener("scroll", onScroll);
	}, []);
	useLayoutEffect(() => {
		const element = viewport.current;
		if (live && pinned && element !== null && last !== undefined) {
			element.scrollTop = element.scrollHeight;
		}
	}, [live, pinned, last]);
	const jump = () => {
		const element = viewport.current;
		if (element !== null) element.scrollTop = element.scrollHeight;
		setPinned(true);
	};
	return { viewportRef, pinned, jump };
}

function SolverLogMarker({ children }: { children: string }) {
	return (
		<p className="border-y border-dashed px-3 py-1 text-center text-xs text-muted-foreground italic">
			{children}
		</p>
	);
}

function SolverLogLine({
	line,
	started,
}: {
	line: RunLogLine;
	started: number;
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
				"flex gap-3 px-3 py-0.75 text-xs leading-5",
				LEVEL_TEXT[levelOf(line.text)],
			)}
		>
			<span className="w-12 shrink-0 text-foreground-faint tabular-nums">
				{seconds === undefined ? "" : t`${seconds}s`}
			</span>
			<span
				className={cn(
					"min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap",
					line.source === "conductor" && "italic",
				)}
			>
				{line.text}
			</span>
		</li>
	);
}

export function SolverLog({
	run,
	ref,
}: {
	run: Run;
	ref?: Ref<HTMLDivElement>;
}) {
	const { t } = useLingui();
	const { lines, hidden, restartedAs, loaded, failed, retry } = useSolverLog(
		run.id,
	);
	const [level, setLevel] = useState<Level | "all">("all");
	const [query, setQuery] = useState("");
	const [downloading, setDownloading] = useState(false);
	const needle = query.trim().toLowerCase();
	const visible = lines.filter(
		(line) =>
			(level === "all" || levelOf(line.text) === level) &&
			line.text.toLowerCase().includes(needle),
	);
	const live = isInFlight(run);
	const { viewportRef, pinned, jump } = useStickToBottom(
		live,
		visible.at(-1)?.seq,
	);
	const started = Date.parse(run.started_at ?? "");

	const copy = async () => {
		const copied = await writeClipboard(
			visible.map((line) => line.text).join("\n"),
		);
		toast.add(
			copied
				? { title: t`Copied the log.` }
				: { title: t`Could not copy the log.`, type: "error" },
		);
	};
	const download = async () => {
		setDownloading(true);
		try {
			saveFile(
				`run-${run.id}.log`,
				new Blob([await readWholeLog(run.id)], { type: "text/plain" }),
			);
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
		if (run.status === "queued") return t`Waiting for the solver to start.`;
		if (run.status === "running") return t`Waiting for output…`;
		return t`The solver wrote no output.`;
	};
	const empty = emptyText();

	return (
		<div ref={ref} data-slot="run-log" className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-3">
					<ToggleGroup
						aria-label={t`Level`}
						className="bg-foreground/7"
						size="xs"
						value={[level]}
						onValueChange={([next]) => {
							if (next !== undefined) setLevel(next as Level | "all");
						}}
					>
						<ToggleGroupItem value="all">{t`All`}</ToggleGroupItem>
						<ToggleGroupItem value="info">{t`Info`}</ToggleGroupItem>
						<ToggleGroupItem value="warn">{t`Warn`}</ToggleGroupItem>
						<ToggleGroupItem value="error">{t`Error`}</ToggleGroupItem>
					</ToggleGroup>
					{live && (
						<Badge className="border-warning/30 bg-warning/10 text-warning-text">
							<RunStatusDot status="running" />
							{t`Streaming`}
						</Badge>
					)}
				</div>
				<div className="flex items-center gap-1">
					<InputGroup variant="filled" className="me-1 h-9 w-60 rounded-md">
						<InputGroupAddon className="ps-3 text-foreground-secondary">
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							type="search"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder={t`Search log`}
							aria-label={t`Search log`}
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
					<TooltipButton
						label={t`Copy the log`}
						variant="ghost"
						size="icon"
						disabled={visible.length === 0}
						onClick={() => void copy()}
					>
						<CopyIcon />
					</TooltipButton>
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
				<p className="text-xs text-destructive">
					{t`Could not refresh the solver's output.`}
				</p>
			)}
			<div className="relative overflow-hidden rounded-md border bg-background">
				<ScrollArea
					className="h-75"
					viewportClassName="py-1.5"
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
									{t`Run restarted on a new worker (attempt ${restartedAs})`}
								</SolverLogMarker>
							)}
							{empty !== undefined && (
								<p className="px-3 py-6 text-center text-sm text-muted-foreground">
									{empty}
								</p>
							)}
							<ol role="log" aria-live="off" aria-label={t`Solver log`}>
								{visible.map((line) => (
									<SolverLogLine key={line.seq} line={line} started={started} />
								))}
							</ol>
						</>
					)}
				</ScrollArea>
				{live && !pinned && (
					<Button
						variant="outline"
						size="xs"
						className="absolute bottom-3 start-1/2 -translate-x-1/2"
						onClick={jump}
					>
						<ArrowDownIcon />
						{t`Jump to latest`}
					</Button>
				)}
			</div>
		</div>
	);
}
