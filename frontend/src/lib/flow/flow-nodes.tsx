import { ArrowsInSimpleIcon, ArrowsOutSimpleIcon } from "@phosphor-icons/react";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import { cn } from "cn";
import type { ReactNode } from "react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import {
	type FlowBoxNode,
	type FlowExpansion,
	type FlowGroupNode,
	type FlowLine,
	type FlowNoteNode,
	HANDLE,
} from "./flow-layout";

// Each class here draws at the sizes `flow-layout.ts` places by: h-10 is HEADER_HEIGHT,
// leading-5 is LINE_HEIGHT, pb-2 is LINES_PADDING and px-3 is LINES_INSET.
export const NODE_TYPES = { box: BoxNode, note: NoteNode, frame: FrameNode };

// React Flow turns pointer events off on a node that cannot be selected or moved.
const HOVERABLE = { pointerEvents: "auto" } as const;

function BoxNode({ data }: NodeProps<FlowBoxNode>) {
	return (
		<div className="flex h-full flex-col rounded-md border bg-card text-card-foreground shadow-xs">
			<Header
				title={<Title title={data.title} description={data.description} />}
				aside={data.aside}
				toggle={<ExpandToggle label={data.label} expansion={data.expansion} />}
			/>
			<Lines
				lines={data.lines}
				charsPerLine={
					data.expansion?.isExpanded ? data.charsPerLine : undefined
				}
			/>
			<Handles />
		</div>
	);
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
		<div className="h-full rounded-lg border bg-muted/50">
			<Header
				title={<CutText text={data.title} />}
				aside={data.aside}
				toggle={<ExpandToggle label={data.label} expansion={data.expansion} />}
			/>
			<Lines
				lines={data.lines}
				charsPerLine={
					data.expansion?.isExpanded ? data.charsPerLine : undefined
				}
			/>
			<Handles />
		</div>
	);
}

function Header({
	title,
	aside,
	toggle,
}: {
	title: ReactNode;
	aside: string | undefined;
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
	charsPerLine,
}: {
	lines: readonly FlowLine[] | undefined;
	charsPerLine: number | undefined;
}) {
	if (lines.length === 0) {
		return null;
	}
	if (charsPerLine !== undefined) {
		return <WrappedLines lines={lines} charsPerLine={charsPerLine} />;
	}
	return (
		<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-3 pb-2 text-xs leading-5">
			{lines.map(({ name, value }) => (
				<div key={name} className="contents">
					<dt
						className="truncate text-muted-foreground"
						title={name}
						style={HOVERABLE}
					>
						{name}
					</dt>
					<dd className="truncate font-mono" title={value} style={HOVERABLE}>
						{value}
					</dd>
				</div>
			))}
		</dl>
	);
}

// Each value takes rows of exactly `charsPerLine` characters, as `flow-layout.ts` counts them.
function WrappedLines({
	lines,
	charsPerLine,
}: {
	lines: readonly FlowLine[];
	charsPerLine: number;
}) {
	return (
		<dl className="px-3 pb-2 text-xs leading-5">
			{lines.map(({ name, value }) => (
				<div key={name}>
					<dt
						className="truncate text-muted-foreground"
						title={name}
						style={HOVERABLE}
					>
						{name}
					</dt>
					<dd
						className="select-text whitespace-pre-wrap break-all font-mono"
						style={{ ...HOVERABLE, width: `${charsPerLine}ch` }}
					>
						{value}
					</dd>
				</div>
			))}
		</dl>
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
