import type { PythonTokenKind } from "@/features/workflows/python-tokens";
import type { ChangeOperation } from "@/features/workflows/values";
import {
	ArrowDownToLineIcon,
	CalendarRangeIcon,
	GitBranchIcon,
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
} from "@/ui/icons";

export const WORKFLOW_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

// What the server's `validate_step_id` takes.
export const STEP_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

// The folders a call keeps its own objects in, beside its function's steps.
export const RESERVED_IN_FUNCTION: readonly string[] = ["recorded", "output"];

export const NEW_FUNCTION_NAME = "function";

export const NEW_PARAMETER_NAME = "value";

export const NEW_PARAMETER_TYPE = "float";

export const NETWORK_TYPE = "Network";

// The names, with "-" for "_", of the loops a generated module imports.
export const LOOP_FUNCTION_NAMES: readonly string[] = [
	"loop-until",
	"for-each",
];

// The names the generated module gives the input, the item and the pass number of a
// loop's body.
export const LOOP_BODY_NAMES: readonly string[] = [
	"loop_input",
	"loop_item",
	"current_pass",
];

// The parameter type a function takes for a value of each catalog kind.
export const PARAMETER_TYPE_OF_KIND: Readonly<Record<string, string>> = {
	network: NETWORK_TYPE,
	number: "float",
	integer: "int",
	boolean: "bool",
	string: "str",
};

// Python's lower-case keywords: a workflow's name, with "_" for "-", names its function.
export const PYTHON_KEYWORDS: ReadonlySet<string> = new Set([
	"and",
	"as",
	"assert",
	"async",
	"await",
	"break",
	"class",
	"continue",
	"def",
	"del",
	"elif",
	"else",
	"except",
	"finally",
	"for",
	"from",
	"global",
	"if",
	"import",
	"in",
	"is",
	"lambda",
	"nonlocal",
	"not",
	"or",
	"pass",
	"raise",
	"return",
	"try",
	"while",
	"with",
	"yield",
]);

// Python's keywords that start with a capital, which a lower-case workflow name never is.
export const PYTHON_CONSTANTS: ReadonlySet<string> = new Set([
	"False",
	"None",
	"True",
]);

// The editor's route reads "new" as a path segment of its own.
export const RESERVED_WORKFLOW_NAME = "new";

export const SUGGESTED_WORKFLOW_NAME = "new-workflow";

export const COPY_SUFFIX = "-copy";

export const WORKFLOW_RENAMES_CHANNEL = "conductor:workflow-renames";

export const WORKFLOWS_SORTS = ["name", "-name", "updated", "-updated"];

export const DOCK_TABS = ["output", "step", "code", "runs"] as const;

export const DOCK_WIDTH_DEFAULT = 400;

export const DOCK_WIDTH_MIN = 280;

export const DESIGNER_WIDTH_MIN = 384;

export const PROJECT_CHECK_TIMEOUT_MS = 5000;

export const STEP_ICONS: ReadonlyMap<string, LucideIcon> = new Map([
	["workflow.load", ArrowDownToLineIcon],
	["workflow.save", HardDriveDownloadIcon],
	["workflow.check", ShieldCheckIcon],
	["workflow.change", PencilLineIcon],
	["workflow.add_constraint", PencilLineIcon],
	["workflow.update_constraint", PencilLineIcon],
	["workflow.remove_constraint", PencilLineIcon],
	["workflow.list_years", CalendarRangeIcon],
	["workflow.slice_year", ScissorsIcon],
	["workflow.add_built_assets", PackagePlusIcon],
	["workflow.solve", PlayIcon],
	["workflow.calculate", SigmaIcon],
]);

export const FRAME_ICONS = {
	loop_until: Repeat2Icon,
	for_each: SplitIcon,
	condition: GitBranchIcon,
} as const;

export type StepTone =
	| "store"
	| "link"
	| "storage-unit"
	| "generator"
	| "brand"
	| "node"
	| "info"
	| "faint";

// Whole class strings, so Tailwind finds them.
export const STEP_TONE_CLASSES: Record<StepTone, string> = {
	store: "bg-type-store",
	link: "bg-type-link",
	"storage-unit": "bg-type-storage-unit",
	generator: "bg-type-generator",
	brand: "bg-brand",
	node: "bg-type-node",
	info: "bg-info",
	faint: "bg-foreground-faint",
};

export const STEP_TONE_TEXT_CLASSES: Record<StepTone, string> = {
	store: "text-type-store",
	link: "text-type-link",
	"storage-unit": "text-type-storage-unit",
	generator: "text-type-generator",
	brand: "text-brand",
	node: "text-type-node",
	info: "text-info",
	faint: "text-foreground-faint",
};

// Parameters whose value says what it is, so the sentence leaves their name out.
export const HIDDEN_LABELS: ReadonlySet<string> = new Set([
	"component_type",
	"name",
	"expression",
	"year",
]);

export const CHECK_PAUSE_MS = 450;

export const PYTHON_TOKEN_CLASSES: Record<PythonTokenKind, string | undefined> =
	{
		comment: "text-foreground-faint italic",
		string: "text-syntax-string",
		number: "text-syntax-number",
		keyword: "text-syntax-keyword",
		type: "text-syntax-function",
		function: "text-syntax-function",
		attribute: undefined,
		plain: undefined,
	};

export const UNDO_HISTORY = 100;

export const UNDO_COALESCE_MS = 1500;

export const DRAFT_WRITE_PAUSE_MS = 500;

export const DRAFT_RECOVERY_WAIT_MS = 5000;

// A value of a sentence that edits in place: the read-only chip's box, as a control.
export const VALUE_CHIP_CLASS =
	"inline-flex min-h-5.5 max-w-full cursor-pointer items-center gap-1 rounded-md border border-border-strong bg-card px-1.5 text-xs wrap-anywhere outline-none transition-colors hover:bg-accent focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand-soft";

export const EMPTY_VALUE_CHIP_CLASS = "border-dashed text-foreground-faint";

// A chip whose value a problem names, as mockup 07 draws it.
export const PROBLEM_CHIP_CLASS = "border-destructive text-destructive";

export const INPUT_STEMS = { network: "network", value: "value" } as const;

// The order the Step tab's How offers them in, as mockup 04 draws it.
export const CHANGE_OPERATIONS: readonly ChangeOperation[] = [
	"$set",
	"$scale",
	"$add",
];

// A Python identifier in snake case: what the backend takes for an input's name.
export const VARIABLE_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

export const FOLDS_STORAGE_KEY = "conductor.workflow-folds";

// The dashboard tabs' distance, so a click still selects.
export const DRAG_DISTANCE = 5;

// The canvas's one description of how a node moves, which each node is described by.
export const DRAG_HELP_ID = "workflow-drag-help";

// What a `$compare` takes, in the order the condition control offers them.
export const CONDITION_OPERATORS = ["<", "<=", ">", ">=", "==", "!="] as const;

// A chip of a condition shown on the condition's hover or focus, as 4b's link icon is.
export const CONDITION_REVEAL_CLASS =
	"w-0 overflow-hidden border-0 px-0 whitespace-nowrap opacity-0 transition-all duration-150 group-focus-within/condition:w-auto group-focus-within/condition:border group-focus-within/condition:px-1.5 group-focus-within/condition:opacity-100 group-hover/condition:w-auto group-hover/condition:border group-hover/condition:px-1.5 group-hover/condition:opacity-100 focus-visible:w-auto focus-visible:border focus-visible:px-1.5 focus-visible:opacity-100 motion-reduce:transition-none";

// A condition's read, as mockup 04 draws `solve.is_feasible`.
export const CONDITION_CHIP_CLASS = "border-success/45 text-success";

// A frame's field in the Step tab: its header's chips in the dock's box.
export const FRAME_FIELD_CLASS =
	"flex min-h-7.5 w-full min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-input bg-card px-1.5 py-1";

// A workflow step often lasts seconds, which main's 5 s run poll would skip.
export const WORKFLOW_RUN_POLL_MS = 1_000;

export const WORKFLOW_RUNS_LISTED = 10;

// The longest value, as JSON, that a step's card shows without being opened.
export const SMALL_VALUE_CHARS = 240;

// The pass circles a loop shows at once, as mockup 16 draws ten passes.
export const WORKFLOW_PASSES_SHOWN = 5;

// The rows of each table a step's preview holds, which the server cuts it to.
export const PREVIEW_ROWS = 10;

// The refusals of a step's preview whose detail says all there is; any other failure
// offers Try again.
export const PREVIEW_REFUSALS: ReadonlySet<string> = new Set([
	"/problems/step-preview-not-found",
	"/problems/workflow-run-unreadable",
	"/problems/step-output-expired",
	"/problems/validation-failed",
]);
