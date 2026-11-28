/** A lower-case token: a framework, a component type, a table or a problem slug. */
export type Token = string;

export const RUN_OUTCOMES = [
	"succeeded",
	"failed",
	"infeasible",
	"cancelled",
] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

const PROJECT_SOURCES = ["dialog", "new_network"] as const;
const NETWORK_SOURCES = ["blank", "copy"] as const;
const IMPORT_OUTCOMES = ["succeeded", "failed", "cancelled"] as const;
const NETWORK_EDITS = ["time_axis", "time_axis_slice", "weightings"] as const;
const SAVE_KINDS = ["components", "series", "constraints"] as const;
const EXPORTS = ["grid", "grid_selection", "constraints", "series"] as const;
const YES_NO = ["yes", "no"] as const;

type OneOf<T extends readonly string[]> = T[number];

/** Each event's properties; `undefined` for one with none. Never a name or text. */
export interface UsageEvents {
	project_created: { source: OneOf<typeof PROJECT_SOURCES> };
	project_renamed: undefined;
	projects_deleted: { count: number };
	network_created: {
		framework: Token;
		source: OneOf<typeof NETWORK_SOURCES>;
	};
	network_imported: {
		framework: Token;
		outcome: OneOf<typeof IMPORT_OUTCOMES>;
		reason?: Token;
	};
	networks_deleted: { count: number };
	network_edited: { what: OneOf<typeof NETWORK_EDITS>; timesteps?: number };
	version_saved: {
		components_added: number;
		components_edited: number;
		components_deleted: number;
		component_types: number;
		series_changed: number;
		constraints: number;
	};
	version_save_refused: { what: OneOf<typeof SAVE_KINDS>; reason: Token };
	draft_discarded: undefined;
	run_started: { framework: Token; saved_first: OneOf<typeof YES_NO> };
	run_cancelled: undefined;
	run_ended: { outcome: RunOutcome; reason?: Token };
	results_exported: { what: OneOf<typeof EXPORTS>; table?: Token };
	run_log_downloaded: undefined;
	versions_compared: undefined;
	version_restored: undefined;
}

export type UsageEventName = keyof UsageEvents;

/** The properties of each event whose values come from a closed list, not just a token. */
export const CLOSED_VALUES: {
	readonly [E in UsageEventName]?: Readonly<Record<string, readonly string[]>>;
} = {
	project_created: { source: PROJECT_SOURCES },
	network_created: { source: NETWORK_SOURCES },
	network_imported: { outcome: IMPORT_OUTCOMES },
	network_edited: { what: NETWORK_EDITS },
	version_save_refused: { what: SAVE_KINDS },
	run_started: { saved_first: YES_NO },
	run_ended: { outcome: RUN_OUTCOMES },
	results_exported: { what: EXPORTS },
};
