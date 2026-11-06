/** A lower-case token: a framework, a component type, a table or a problem slug. */
export type Token = string;

export const OUTCOMES = [
	"succeeded",
	"failed",
	"infeasible",
	"cancelled",
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const IMPORT_OUTCOMES = ["succeeded", "failed"] as const;
export type ImportOutcome = (typeof IMPORT_OUTCOMES)[number];

export const SAVE_KINDS = [
	"constraints",
	"derived_values",
	"components",
] as const;
export type SaveKind = (typeof SAVE_KINDS)[number];

export const RESULTS_TABS = [
	"log",
	"results",
	"measures",
	"derived-values",
	"constraints",
] as const;
export type ResultsTab = (typeof RESULTS_TABS)[number];

/** Each event's properties; `undefined` for one with none. Never a name or text. */
export interface UsageEvents {
	project_created: undefined;
	project_renamed: undefined;
	project_deleted: undefined;
	network_created: { framework: Token };
	network_imported: {
		framework: Token;
		outcome: ImportOutcome;
		reason?: Token;
	};
	network_copied: undefined;
	network_deleted: undefined;
	component_added: { component_type: Token; count: number };
	component_edited: { component_type: Token; count: number };
	component_deleted: { component_type: Token; count: number };
	series_uploaded: { component_type: Token };
	series_edited: { component_type: Token };
	timesteps_changed: { count: number };
	constraints_saved: { count: number };
	derived_values_saved: { count: number };
	save_refused: { what: SaveKind; reason: Token };
	run_started: { framework: Token };
	run_ended: { outcome: Outcome; reason?: Token };
	results_tab_opened: { tab: ResultsTab };
	results_downloaded: { table: Token };
	run_log_downloaded: undefined;
	runs_compared: { run_count: number };
	series_view_opened: undefined;
	versions_compared: undefined;
	version_restored: undefined;
}

export type UsageEventName = keyof UsageEvents;

/** Properties whose values come from a closed list, not just a token. */
export const CLOSED_VALUES: Record<string, readonly string[]> = {
	outcome: [...OUTCOMES, ...IMPORT_OUTCOMES],
	what: SAVE_KINDS,
	tab: RESULTS_TABS,
};
