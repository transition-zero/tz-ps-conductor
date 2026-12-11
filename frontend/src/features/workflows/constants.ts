export const WORKFLOW_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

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

// The editor's route reads "new" as a path segment of its own.
export const RESERVED_WORKFLOW_NAME = "new";

export const SUGGESTED_WORKFLOW_NAME = "new-workflow";

export const WORKFLOWS_SORTS = ["name", "-name", "updated", "-updated"];

export const DOCK_TABS = ["output", "step", "code", "runs"] as const;

export const DOCK_WIDTH_DEFAULT = 400;

export const DOCK_WIDTH_MIN = 280;

export const DESIGNER_WIDTH_MIN = 384;

export const PROJECT_CHECK_TIMEOUT_MS = 5000;
