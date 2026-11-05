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
	type FlowGroupNode,
	type FlowLine,
	type FlowNoteNode,
	HANDLE,
} from "./flow-layout";

// Each class here draws at the sizes `flow-layout.ts` places by: h-10 is HEADER_HEIGHT,
// leading-5 is LINE_HEIGHT and pb-2 is LINES_PADDING.
export const NODE_TYPES = { box: BoxNode, note: NoteNode, frame: FrameNode };

// React Flow turns pointer events off on a node that cannot be selected or moved.
const HOVERABLE = { pointerEvents: "auto" } as const;

function BoxNode({ data }: NodeProps<FlowBoxNode>) {
	return (
		<div className="flex h-full flex-col rounded-md border bg-card text-card-foreground shadow-xs">
			<Header
				title={<Title title={data.title} description={data.description} />}
				aside={data.aside}
			/>
			<Lines lines={data.lines} />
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
			<Header title={<CutText text={data.title} />} aside={data.aside} />
			<Lines lines={data.lines} />
			<Handles />
		</div>
	);
}

function Header({
	title,
	aside,
}: {
	title: ReactNode;
	aside: string | undefined;
}) {
	return (
		<div className="flex h-10 shrink-0 items-center justify-between gap-3 px-3 font-medium text-sm">
			{title}
			{aside !== undefined && (
				<CutText
					text={aside}
					className="font-mono font-normal text-muted-foreground text-xs"
				/>
			)}
		</div>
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

function Lines({ lines = [] }: { lines: readonly FlowLine[] | undefined }) {
	if (lines.length === 0) {
		return null;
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
