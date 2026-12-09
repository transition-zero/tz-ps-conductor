import type { DrawnFrameKind } from "@/features/workflows/form";
import type { FlowType } from "@/features/workflows/steps";
import {
	ArrowDownToLineIcon,
	BoxIcon,
	CalendarRangeIcon,
	GitBranchIcon,
	GitForkIcon,
	HardDriveDownloadIcon,
	type LucideIcon,
	PackagePlusIcon,
	PencilLineIcon,
	PlayIcon,
	Repeat2Icon,
	ScissorsIcon,
	ShieldCheckIcon,
	SigmaIcon,
	SplitIcon,
	TableIcon,
} from "@/ui/icons";

/** The classes that draw each colour family; whole strings so Tailwind finds them. */
export const FLOW_CLASSES: Record<
	FlowType,
	{ fill: string; text: string; border: string; wire: string }
> = {
	network: {
		fill: "bg-flow-network",
		text: "text-flow-network",
		border: "border-flow-network",
		wire: "bg-flow-network",
	},
	solve: {
		fill: "bg-flow-solve",
		text: "text-flow-solve",
		border: "border-flow-solve",
		wire: "bg-flow-solve",
	},
	number: {
		fill: "bg-flow-number",
		text: "text-flow-number",
		border: "border-flow-number",
		wire: "bg-flow-number",
	},
	ref: {
		fill: "bg-flow-ref",
		text: "text-flow-ref",
		border: "border-flow-ref",
		wire: "bg-flow-ref",
	},
	table: {
		fill: "bg-flow-table",
		text: "text-flow-table",
		border: "border-flow-table",
		wire: "bg-flow-table",
	},
	neutral: {
		fill: "bg-flow-neutral",
		text: "text-foreground-faint",
		border: "border-border-strong",
		wire: "bg-border-strong",
	},
	bool: {
		fill: "bg-flow-bool",
		text: "text-flow-bool",
		border: "border-flow-bool",
		wire: "bg-flow-bool",
	},
};

export const STEP_ICONS: Record<string, LucideIcon> = {
	"workflow.load": ArrowDownToLineIcon,
	"workflow.save": HardDriveDownloadIcon,
	"workflow.check": ShieldCheckIcon,
	"workflow.change": PencilLineIcon,
	"workflow.add_constraint": PencilLineIcon,
	"workflow.update_constraint": PencilLineIcon,
	"workflow.remove_constraint": PencilLineIcon,
	"workflow.list_years": CalendarRangeIcon,
	"workflow.slice_year": ScissorsIcon,
	"workflow.add_built_assets": PackagePlusIcon,
	"workflow.solve": PlayIcon,
	"workflow.calculate": SigmaIcon,
};

export const FLOW_ICONS: Record<FlowType, LucideIcon> = {
	network: BoxIcon,
	solve: PlayIcon,
	number: SigmaIcon,
	ref: HardDriveDownloadIcon,
	table: TableIcon,
	neutral: BoxIcon,
	bool: ShieldCheckIcon,
};

export const FRAME_ICONS = {
	loop_until: Repeat2Icon,
	for_each: SplitIcon,
	condition: GitBranchIcon,
	branches: GitForkIcon,
} as const satisfies Record<DrawnFrameKind, LucideIcon>;

// The pause after the last keystroke before the draft is checked.
export const CHECK_PAUSE_MS = 450;

// How often a live run's statuses are read.
export const POLL_MS = 1000;

// A value whose JSON is longer than this opens under its node only on request.
export const SMALL_VALUE_CHARS = 240;

// A control that only edits, hidden while the canvas shows an earlier version read only.
export const EDIT_ONLY = "group-data-read-only/canvas:hidden";

export const CHIP =
	"inline-flex h-5.5 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60";

export const PICK = `${CHIP} bg-accent text-foreground hover:bg-secondary aria-expanded:bg-secondary`;
