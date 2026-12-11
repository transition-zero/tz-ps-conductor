export const WORKFLOW_NAME = /^[a-z][a-z0-9-]*$/;

// The editor's route reads "new" as a path segment of its own.
export const RESERVED_WORKFLOW_NAME = "new";

export const SUGGESTED_WORKFLOW_NAME = "new-workflow";

export const WORKFLOWS_SORTS = ["name", "-name", "updated", "-updated"];

export const DOCK_TABS = ["output", "step", "code", "runs"] as const;

export const DOCK_WIDTH_DEFAULT = 400;

export const DOCK_WIDTH_MIN = 280;

export const DESIGNER_WIDTH_MIN = 384;
