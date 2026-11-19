import { ArrowsInSimpleIcon, ArrowsOutSimpleIcon } from "@phosphor-icons/react";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { cn } from "cn";
import { type ReactNode, useId } from "react";
import { StatusDot, StatusPill } from "#/ui/components/status";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import {
	type FlowBoxNode,
	type FlowDot,
	type FlowExpansion,
	type FlowGroupNode,
	type FlowLine,
	type FlowNoteNode,
	type FlowStatus,
	type FlowStrip,
	HANDLE,
} from "./flow-layout";

// Each class here draws at the sizes `flow-layout.ts` places by: h-10 is HEADER_HEIGHT,
// leading-5 is LINE_HEIGHT, pb-2 is LINES_PADDING, px-3 is LINES_INSET and h-8 is STRIP_HEIGHT.
export const NODE_TYPES = {
	box: BoxNode,
	note: NoteNode,
	frame: FrameNode,
	mark: DropMarkNode,
};

// React Flow turns pointer events off on a node that cannot be selected or moved.
const HOVERABLE = { pointerEvents: "auto" } as const;

function BoxNode({ data }: NodeProps<FlowBoxNode>) {
	// A fixed box is a part of the node that holds it, not a step of the column.
	return (
		<div
			className={cn(
				"flex h-full flex-col rounded-md border",
				data.isFixed === true
					? "border-dashed bg-muted/40 text-muted-foreground"
					: "bg-card text-card-foreground shadow-xs",
				data.isOpen && "ring-2 ring-ring",
				data.isRefused === true && "border-destructive ring-2 ring-destructive",
			)}
		>
			<Header
				title={
					<OpenableTitle
						title={data.title}
						description={data.description}
						onOpen={data.onOpen}
					/>
				}
				aside={data.aside}
				status={data.status}
				toggle={<ExpandToggle label={data.label} expansion={data.expansion} />}
			/>
			<Lines
				lines={data.lines}
				reason={data.reason}
				refusedName={data.refusedName}
				charsPerLine={
					data.expansion?.isExpanded ? data.charsPerLine : undefined
				}
			/>
			<Handles />
		</div>
	);
}

function OpenableTitle({
	title,
	description,
	onOpen,
}: {
	title: string;
	description?: string;
	onOpen?: () => void;
}) {
	const shown = <Title title={title} description={description} />;
	if (onOpen === undefined) {
		return shown;
	}
	return (
		<button
			type="button"
			onClick={onOpen}
			className="nopan min-w-0 cursor-pointer text-left"
			style={HOVERABLE}
		>
			{shown}
		</button>
	);
}

/** Where the node a modeller holds would land. */
function DropMarkNode() {
	return <div className="h-full w-full rounded-full bg-primary" />;
}

function NoteNode({ data }: NodeProps<FlowNoteNode>) {
	return (
		<div className="flex h-full items-center justify-center rounded-full border border-dashed bg-background px-3 text-muted-foreground text-xs">
			<CutText text={data.title} />
			<Handles />
		</div>
	);
}

function FrameNode({ data }: NodeProps<FlowGroupNode>) {
	return (
		<div
			className={cn(
				"h-full rounded-lg border bg-muted/50",
				data.isRefused === true && "border-destructive",
			)}
		>
			<Header
				title={<CutText text={data.title} />}
				aside={data.aside}
				status={data.status}
				toggle={<ExpandToggle label={data.label} expansion={data.expansion} />}
			/>
			<Lines
				lines={data.lines}
				reason={data.reason}
				refusedName={data.refusedName}
				charsPerLine={
					data.expansion?.isExpanded ? data.charsPerLine : undefined
				}
			/>
			<Strip strip={data.strip} />
			<Handles />
		</div>
	);
}

function Header({
	title,
	aside,
	status,
	toggle,
}: {
	title: ReactNode;
	aside: string | undefined;
	status: FlowStatus | undefined;
	toggle: ReactNode;
}) {
	return (
		<div className="flex h-10 shrink-0 items-center justify-between gap-3 px-3 font-medium text-sm">
			{title}
			<div className="flex min-w-0 items-center gap-2 font-normal">
				{aside !== undefined && (
					<CutText
						text={aside}
						className="font-mono font-normal text-muted-foreground text-xs"
					/>
				)}
				{status !== undefined && (
					<StatusPill
						tone={status.tone}
						pulse={status.isPulsing}
						className="shrink-0"
					>
						{status.text}
					</StatusPill>
				)}
				{toggle}
			</div>
		</div>
	);
}

// `nopan` keeps a press on the button from starting a pan of the graph.
function ExpandToggle({
	label,
	expansion,
}: {
	label: string;
	expansion: FlowExpansion | undefined;
}) {
	if (expansion === undefined) {
		return null;
	}
	const { isExpanded, onToggle } = expansion;
	const Icon = isExpanded ? ArrowsInSimpleIcon : ArrowsOutSimpleIcon;
	return (
		<button
			type="button"
			aria-expanded={isExpanded}
			aria-label={`${isExpanded ? "Collapse" : "Expand"} ${label}`}
			onClick={onToggle}
			className="nopan grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
			style={HOVERABLE}
		>
			<Icon className="size-3.5" />
		</button>
	);
}

function Title({
	title,
	description,
}: {
	title: string;
	description: string | undefined;
}) {
	if (description === undefined) {
		return <CutText text={title} />;
	}
	return (
		<Tooltip>
			<TooltipTrigger render={<span className="truncate" style={HOVERABLE} />}>
				{title}
			</TooltipTrigger>
			<TooltipContent className="flex-col items-start">
				<span className="font-medium">{title}</span>
				<span>{description}</span>
			</TooltipContent>
		</Tooltip>
	);
}

function CutText({ text, className }: { text: string; className?: string }) {
	return (
		<span className={cn("truncate", className)} title={text} style={HOVERABLE}>
			{text}
		</span>
	);
}

function Lines({
	lines = [],
	reason,
	refusedName,
	charsPerLine,
}: {
	lines: readonly FlowLine[] | undefined;
	reason: string | undefined;
	refusedName?: string;
	charsPerLine: number | undefined;
}) {
	if (lines.length === 0 && reason === undefined) {
		return null;
	}
	if (charsPerLine !== undefined) {
		return (
			<WrappedLines
				lines={lines}
				reason={reason}
				refusedName={refusedName}
				charsPerLine={charsPerLine}
			/>
		);
	}
	return (
		<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-3 pb-2 text-xs leading-5">
			{lines.map((line) => (
				<Line
					key={line.name}
					line={line}
					isRefused={isRefusedLine(line, refusedName)}
				/>
			))}
			{reason !== undefined && (
				<Line line={{ name: "reason", value: reason }} />
			)}
		</dl>
	);
}

function Line({ line, isRefused }: { line: FlowLine; isRefused?: boolean }) {
	return (
		<div className="contents">
			<dt
				className={cn(
					"truncate",
					isRefused === true
						? "font-medium text-destructive"
						: "text-muted-foreground",
				)}
				title={line.name}
				style={HOVERABLE}
			>
				{line.name}
			</dt>
			<dd
				className={cn(
					"truncate font-mono",
					isRefused === true && "text-destructive",
				)}
				title={line.value}
				style={HOVERABLE}
			>
				{line.value}
			</dd>
		</div>
	);
}

/** A line the check named, or one the editor marks because the field has no value. */
function isRefusedLine(
	line: FlowLine,
	refusedName: string | undefined,
): boolean {
	return line.isRefused === true || line.name === refusedName;
}

// `nopan` keeps a press on a dot from starting a pan of the graph.
function Strip({ strip }: { strip: FlowStrip | undefined }) {
	const labelId = useId();
	if (strip === undefined) {
		return null;
	}
	return (
		<div
			className="nopan flex h-8 items-center gap-3 px-3 pb-2 text-xs"
			style={HOVERABLE}
		>
			<span id={labelId} className="text-muted-foreground">
				{strip.label}
			</span>
			<fieldset
				aria-labelledby={labelId}
				className="flex min-w-0 gap-0.5 overflow-x-auto"
			>
				{strip.dots.map((dot) => (
					<DotButton key={dot.id} dot={dot} onSelect={strip.onSelect} />
				))}
			</fieldset>
		</div>
	);
}

function DotButton({
	dot,
	onSelect,
}: {
	dot: FlowDot;
	onSelect: (id: string) => void;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<button
						type="button"
						aria-label={dot.label}
						aria-pressed={dot.isSelected}
						onClick={() => onSelect(dot.id)}
						className="flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-pressed:ring-2 aria-pressed:ring-foreground/50 aria-pressed:ring-inset"
					/>
				}
			>
				<StatusDot tone={dot.tone} pulse={dot.isPulsing} className="size-2.5" />
			</TooltipTrigger>
			<TooltipContent>{dot.label}</TooltipContent>
		</Tooltip>
	);
}

function WrappedLines({
	lines,
	reason,
	refusedName,
	charsPerLine,
}: {
	lines: readonly FlowLine[];
	reason: string | undefined;
	// The line the check named, drawn apart from the rest.
	refusedName?: string;
	charsPerLine: number;
}) {
	return (
		<dl className="px-3 pb-2 text-xs leading-5">
			{lines.map((line) => (
				<WrappedLine
					key={line.name}
					line={line}
					isRefused={isRefusedLine(line, refusedName)}
					charsPerLine={charsPerLine}
				/>
			))}
			{reason !== undefined && (
				<WrappedLine
					line={{ name: "reason", value: reason }}
					charsPerLine={charsPerLine}
				/>
			)}
		</dl>
	);
}

// Each value takes rows of exactly `charsPerLine` characters, as `flow-layout.ts` counts them.
function WrappedLine({
	line,
	isRefused,
	charsPerLine,
}: {
	line: FlowLine;
	isRefused?: boolean;
	charsPerLine: number;
}) {
	return (
		<div>
			<dt
				className={cn(
					"truncate",
					isRefused === true
						? "font-medium text-destructive"
						: "text-muted-foreground",
				)}
				title={line.name}
				style={HOVERABLE}
			>
				{line.name}
			</dt>
			<dd
				className="select-text whitespace-pre-wrap break-all font-mono"
				style={{ ...HOVERABLE, width: `${charsPerLine}ch` }}
			>
				{line.value}
			</dd>
		</div>
	);
}

function Handles() {
	return (
		<>
			<Handle
				id={HANDLE.in}
				type="target"
				position={Position.Top}
				isConnectable={false}
			/>
			<Handle
				id={HANDLE.out}
				type="source"
				position={Position.Bottom}
				isConnectable={false}
			/>
			<Handle
				id={HANDLE.linkIn}
				type="target"
				position={Position.Right}
				isConnectable={false}
			/>
			<Handle
				id={HANDLE.linkOut}
				type="source"
				position={Position.Right}
				isConnectable={false}
			/>
		</>
	);
}
