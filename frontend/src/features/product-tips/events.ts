/** A lower-case token: a framework, a component type, a table or a problem slug. */
type Token = string;

const RUN_OUTCOMES = [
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
// Every non-empty set of the save's kinds, in this order. One refusal sends one event:
// Userpilot drops an event whose name is already waiting to be sent.
const SAVE_KINDS = [
	"components",
	"series",
	"constraints",
	"components,series",
	"components,constraints",
	"series,constraints",
	"components,series,constraints",
] as const;
const EXPORTS = [
	"grid",
	"grid_selection",
	"constraints",
	"constraint_results",
	"series",
	"chart",
] as const;
const EXPORT_FORMATS = ["png", "svg", "csv"] as const;
const YES_NO = ["yes", "no"] as const;
const NETWORK_SIZES = ["under_1k", "1k_10k", "over_10k"] as const;
const RUN_DURATIONS = ["under_1m", "1m_10m", "10m_1h", "over_1h"] as const;
const SETTING_PLACES = ["welcome", "settings"] as const;
const WELCOME_STEPS = ["solver", "data_folder", "ai_agents"] as const;
const NEWSLETTER_FAILURES = [
	"invalid_email",
	"http_error",
	"network",
	"timeout",
] as const;
const START_STAGES = ["backend_exit", "backend_timeout", "other"] as const;
const GRIDS = [
	"projects",
	"networks",
	"components",
	"map_table",
	"series",
	"constraints",
	"constraint_cells",
	"statistics",
	"table_card",
	"table_card_settings",
] as const;
const EDIT_GRIDS = ["components", "map_table"] as const;
const ADD_VIAS = ["row", "panel", "duplicate", "csv_import"] as const;
const ADD_METHODS = ["row", "panel"] as const;
const ADD_FROMS = ["toolbar", "menu", "footer"] as const;
const EDIT_VIAS = [
	"grid_cell",
	"inspector",
	"panel",
	"paste",
	"fill_down",
	"csv_import",
	"set_cells",
	"clear",
	"tick",
] as const;
const UNDO_VIAS = [
	"undo_button",
	"undo_shortcut",
	"revert_cells",
	"revert_row",
	"undo_toast",
	"undo_import",
] as const;
const SERIES_VIAS = [
	"cell",
	"paste",
	"load_file",
	"import_sheet",
	"copy_from_component",
	"add",
] as const;
const CONSTRAINT_ADD_VIAS = [
	"row",
	"panel",
	"duplicate",
	"csv_import",
] as const;
const TYPE_VIAS = [
	"type_list",
	"type_switcher",
	"map_table",
	"search",
] as const;
const TYPE_PLACES = ["type_switcher", "type_list"] as const;
const FILTER_KINDS = ["search", "values", "number"] as const;
const SORT_DIRECTIONS = ["asc", "desc", "none"] as const;
const COLUMN_VIEW_NAMES = [
	"default",
	"essential",
	"unit_commitment",
	"modified",
	"results",
	"saved",
] as const;
const RESIZE_HOWS = ["drag", "reset_widths"] as const;
const VIEW_ACTIONS = ["saved", "renamed", "deleted", "delete_undone"] as const;
const CARD_KINDS = ["chart", "table", "metric", "markdown"] as const;
const CHART_TYPES = [
	"column",
	"stacked_column",
	"bar",
	"line",
	"stacked_line",
	"area",
	"stacked_area",
	"pie",
	"treemap",
] as const;
const CARD_SETTINGS = [
	"preset",
	"source",
	"component_type",
	"value",
	"x_axis",
	"colour",
	"facet",
	"aggregate",
	"resolution",
	"chart_type",
	"x_limit",
	"filter",
	"columns",
	"label",
	"text",
] as const;
const CARD_RESIZE_VIAS = [
	"drag_edge",
	"fit_double_click",
	"width_menu",
	"taller",
	"shorter",
	"fit_height",
] as const;
const TIME_WINDOW_SCOPES = ["page", "card"] as const;
const DASHBOARD_RENAME_VIAS = ["menu", "double_click", "title"] as const;
const DASHBOARD_REORDER_VIAS = ["menu", "drag"] as const;
const PANELS = [
	"type_list",
	"map_table",
	"inspector",
	"customise",
	"solve_log",
] as const;
const LOG_FROMS = ["status_pill", "view_log"] as const;
const RUN_STATUSES = ["running", "succeeded", "failed"] as const;
const LOG_ACTIONS = [
	"level_filter",
	"search",
	"wrap",
	"copy",
	"jump_to_latest",
] as const;
const LOG_LEVELS = ["info", "warn", "error"] as const;
const LOG_PLACES = ["sheet", "run_card"] as const;
const RESIZED_PANELS = [
	"side_panel",
	"map_table",
	"solve_log",
	"card_editor",
] as const;
const FULL_VIEW_PLACES = ["components", "map", "card"] as const;
const FULL_VIEW_VIAS = ["button", "card_menu", "exit_bar", "escape"] as const;
const MAP_LAYERS = [
	"buses",
	"lines",
	"links",
	"transformers",
	"generators",
	"loads",
	"storage_units",
	"stores",
	"bus_names",
] as const;
const THEMES = ["light", "dark", "system"] as const;
const SHOWN_THEMES = ["light", "dark"] as const;
const SEARCH_VIAS = ["shortcut", "search_pill"] as const;
const SEARCH_RESULTS = [
	"project",
	"network",
	"component_type",
	"component",
	"action",
] as const;
const BREADCRUMB_PARTS = [
	"home",
	"project",
	"project_switcher",
	"network",
	"network_switcher",
	"version_switcher",
] as const;
const PREVIEWS = [
	"network_quick_look",
	"project_details",
	"network_details",
	"series_preview",
	"statistic_preview",
] as const;
const PREVIEW_FROMS = ["button", "row_menu", "hover"] as const;
const FEEDBACK_KINDS = ["bug", "idea", "feedback"] as const;
const RATINGS = ["like", "dislike", "none"] as const;
const COMPARE_PAIRS = ["two_versions", "draft_vs_base"] as const;
const COMPARE_FROMS = [
	"version_history",
	"draft_row",
	"overview",
	"breadcrumb",
	"network_menu",
	"history_tab",
] as const;
const CHANGE_SECTIONS = [
	"components",
	"series",
	"constraints",
	"custom_statistics",
	"time_axis",
	"weightings",
] as const;
const MOVE_OUTCOMES = ["moved", "cancelled"] as const;
const TAKE_OVER_FROMS = [
	"band",
	"series_panel",
	"version_switcher",
	"header",
	"restore_bar",
] as const;
const GUROBI_OUTCOMES = [
	"added",
	"failed",
	"still_downloading",
	"cancelled",
] as const;
const AI_AGENT_STATES = ["on", "off"] as const;
const SOLVERS = ["highs", "gurobi"] as const;
const FOLDER_CHOICES = ["default", "custom"] as const;
const STEP_VIAS = ["continue", "back"] as const;
const MCP_COPIES = ["address", "prompt"] as const;

type OneOf<T extends readonly string[]> = T[number];

/** Never a name or text. */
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
	run_started: {
		framework: Token;
		saved_first: OneOf<typeof YES_NO>;
		method?: Token;
		first_run?: OneOf<typeof YES_NO>;
		solver?: Token;
		algorithm?: Token;
		fix_capacities?: OneOf<typeof YES_NO>;
		fix_dispatch?: OneOf<typeof YES_NO>;
		advanced_changed?: number;
		custom_options?: number;
		network_size?: OneOf<typeof NETWORK_SIZES>;
	};
	run_cancelled: undefined;
	run_ended: {
		outcome: RunOutcome;
		reason?: Token;
		duration?: OneOf<typeof RUN_DURATIONS>;
	};
	results_exported: {
		what: OneOf<typeof EXPORTS>;
		table?: Token;
		format?: OneOf<typeof EXPORT_FORMATS>;
	};
	run_log_downloaded: undefined;
	versions_compared: {
		pair: OneOf<typeof COMPARE_PAIRS>;
		from?: OneOf<typeof COMPARE_FROMS>;
	};
	version_restored: undefined;
	welcome_completed: {
		solver: OneOf<typeof SOLVERS>;
		ai_agents: OneOf<typeof AI_AGENT_STATES>;
		data_folder: OneOf<typeof FOLDER_CHOICES>;
		skipped: OneOf<typeof YES_NO>;
	};
	welcome_step_completed: {
		step: OneOf<typeof WELCOME_STEPS>;
		via: OneOf<typeof STEP_VIAS>;
	};
	gurobi_licence_added: {
		outcome: OneOf<typeof GUROBI_OUTCOMES>;
		where: OneOf<typeof SETTING_PLACES>;
	};
	ai_agents_toggled: {
		on: OneOf<typeof YES_NO>;
		where: OneOf<typeof SETTING_PLACES>;
	};
	mcp_setup_copied: {
		what: OneOf<typeof MCP_COPIES>;
		where: OneOf<typeof SETTING_PLACES>;
	};
	newsletter_subscribed: undefined;
	newsletter_subscribe_failed: {
		reason: OneOf<typeof NEWSLETTER_FAILURES>;
		status?: number;
	};
	usage_data_turned_off: { where: OneOf<typeof SETTING_PLACES> };
	usage_data_turned_on: undefined;
	error_shown: { type: Token };
	last_start_failed: { stage: OneOf<typeof START_STAGES> };
	components_added: {
		via: OneOf<typeof ADD_VIAS>;
		grid: OneOf<typeof EDIT_GRIDS>;
		from?: OneOf<typeof ADD_FROMS>;
		component_type: Token;
		count: number;
	};
	components_edited: {
		via: OneOf<typeof EDIT_VIAS>;
		grid?: OneOf<typeof EDIT_GRIDS>;
		component_type: Token;
		cells: number;
	};
	components_renamed: {
		component_type: Token;
		grid?: OneOf<typeof EDIT_GRIDS>;
	};
	components_removed: { component_type: Token; count: number };
	edit_undone: { via: OneOf<typeof UNDO_VIAS>; count: number };
	add_method_switched: { method: OneOf<typeof ADD_METHODS> };
	series_edited: {
		via: OneOf<typeof SERIES_VIAS>;
		component_type: Token;
		attribute?: Token;
		cells: number;
	};
	series_removed: { count: number };
	series_template_downloaded: undefined;
	custom_constraints_added: {
		via: OneOf<typeof CONSTRAINT_ADD_VIAS>;
		count: number;
	};
	custom_constraints_edited: { cells: number };
	custom_constraints_renamed: undefined;
	custom_constraints_removed: { count: number };
	component_type_opened: {
		component_type: Token;
		advanced: OneOf<typeof YES_NO>;
		via: OneOf<typeof TYPE_VIAS>;
	};
	advanced_types_toggled: {
		where: OneOf<typeof TYPE_PLACES>;
		shown: OneOf<typeof YES_NO>;
	};
	grid_filtered: {
		grid: OneOf<typeof GRIDS>;
		kind: OneOf<typeof FILTER_KINDS>;
		filters: number;
		rows_shown: number;
		cleared: OneOf<typeof YES_NO>;
	};
	changed_only_toggled: {
		grid: OneOf<typeof EDIT_GRIDS>;
		on: OneOf<typeof YES_NO>;
	};
	grid_sorted: {
		grid: OneOf<typeof GRIDS>;
		direction: OneOf<typeof SORT_DIRECTIONS>;
	};
	column_view_picked: {
		grid: OneOf<typeof GRIDS>;
		view: OneOf<typeof COLUMN_VIEW_NAMES>;
	};
	column_picked: {
		grid: OneOf<typeof GRIDS>;
		component_type?: Token;
		shown: number;
		hidden: number;
		column?: Token;
	};
	column_resized: {
		grid: OneOf<typeof GRIDS>;
		how: OneOf<typeof RESIZE_HOWS>;
	};
	column_moved: { grid: OneOf<typeof GRIDS> };
	saved_view_changed: {
		grid: OneOf<typeof GRIDS>;
		action: OneOf<typeof VIEW_ACTIONS>;
	};
	card_added: {
		kind: OneOf<typeof CARD_KINDS>;
		chart_type?: OneOf<typeof CHART_TYPES>;
	};
	card_edited: {
		kind: OneOf<typeof CARD_KINDS>;
		what: OneOf<typeof CARD_SETTINGS>;
	};
	card_resized: {
		kind: OneOf<typeof CARD_KINDS>;
		via: OneOf<typeof CARD_RESIZE_VIAS>;
	};
	card_duplicated: { kind: OneOf<typeof CARD_KINDS> };
	card_removed: {
		kind: OneOf<typeof CARD_KINDS>;
		undone: OneOf<typeof YES_NO>;
	};
	card_reset: { kind: OneOf<typeof CARD_KINDS> };
	time_window_changed: {
		scope: OneOf<typeof TIME_WINDOW_SCOPES>;
		cleared: OneOf<typeof YES_NO>;
	};
	dashboard_opened: { default: OneOf<typeof YES_NO>; dashboards: number };
	dashboard_added: undefined;
	dashboard_duplicated: undefined;
	dashboard_renamed: { via?: OneOf<typeof DASHBOARD_RENAME_VIAS> };
	dashboard_reordered: { via: OneOf<typeof DASHBOARD_REORDER_VIAS> };
	dashboard_deleted: undefined;
	dashboard_delete_undone: undefined;
	dashboard_defaults_restored: undefined;
	panel_toggled: {
		panel: OneOf<typeof PANELS>;
		open: OneOf<typeof YES_NO>;
		from?: OneOf<typeof LOG_FROMS>;
		run_status?: OneOf<typeof RUN_STATUSES>;
	};
	log_used: {
		action: OneOf<typeof LOG_ACTIONS>;
		level?: OneOf<typeof LOG_LEVELS>;
		where: OneOf<typeof LOG_PLACES>;
	};
	panel_resized: {
		panel: OneOf<typeof RESIZED_PANELS>;
		reset: OneOf<typeof YES_NO>;
	};
	full_view_toggled: {
		open: OneOf<typeof YES_NO>;
		where: OneOf<typeof FULL_VIEW_PLACES>;
		via: OneOf<typeof FULL_VIEW_VIAS>;
	};
	map_layers_changed: {
		layer: OneOf<typeof MAP_LAYERS>;
		shown: OneOf<typeof YES_NO>;
	};
	map_legend_opened: undefined;
	map_filtered: undefined;
	theme_in_use: {
		theme: OneOf<typeof THEMES>;
		shows: OneOf<typeof SHOWN_THEMES>;
	};
	theme_changed: { theme: OneOf<typeof THEMES> };
	search_opened: { via: OneOf<typeof SEARCH_VIAS> };
	search_result_picked: { kind: OneOf<typeof SEARCH_RESULTS> };
	search_typed: { result_count: number };
	breadcrumb_used: { part: OneOf<typeof BREADCRUMB_PARTS> };
	preview_opened: {
		what: OneOf<typeof PREVIEWS>;
		from: OneOf<typeof PREVIEW_FROMS>;
	};
	activity_tray_opened: { running: number };
	feedback_opened: {
		kind: OneOf<typeof FEEDBACK_KINDS>;
		rating?: OneOf<typeof RATINGS>;
	};
	docs_opened: undefined;
	change_opened: { section: OneOf<typeof CHANGE_SECTIONS> };
	changes_moved: {
		outcome: OneOf<typeof MOVE_OUTCOMES>;
		renamed: number;
		dropped: number;
	};
	draft_taken_over: { from: OneOf<typeof TAKE_OVER_FROMS> };
	network_renamed: undefined;
	network_exported: { format: Token };
	project_described: undefined;
	custom_statistic_saved: undefined;
	custom_statistic_deleted: undefined;
}

export type UsageEventName = keyof UsageEvents;

export type Kind = "number" | "token" | readonly string[];
export type PropertyKind = Kind | { readonly optional: Kind };

const optional = <K extends Kind>(kind: K) => ({ optional: kind });

type KindOf<T> = [T] extends [number]
	? "number"
	: string extends T
		? "token"
		: readonly T[];

type Kinds<P> = {
	readonly [K in keyof P]-?: undefined extends P[K]
		? { readonly optional: KindOf<NonNullable<P[K]>> }
		: KindOf<P[K]>;
};

export const PROPERTIES: {
	readonly [E in UsageEventName]: UsageEvents[E] extends undefined
		? Readonly<Record<string, never>>
		: Kinds<UsageEvents[E]>;
} = {
	project_created: { source: PROJECT_SOURCES },
	project_renamed: {},
	projects_deleted: { count: "number" },
	network_created: { framework: "token", source: NETWORK_SOURCES },
	network_imported: {
		framework: "token",
		outcome: IMPORT_OUTCOMES,
		reason: optional("token"),
	},
	networks_deleted: { count: "number" },
	network_edited: { what: NETWORK_EDITS, timesteps: optional("number") },
	version_saved: {
		components_added: "number",
		components_edited: "number",
		components_deleted: "number",
		component_types: "number",
		series_changed: "number",
		constraints: "number",
	},
	version_save_refused: { what: SAVE_KINDS, reason: "token" },
	draft_discarded: {},
	run_started: {
		framework: "token",
		saved_first: YES_NO,
		method: optional("token"),
		first_run: optional(YES_NO),
		solver: optional("token"),
		algorithm: optional("token"),
		fix_capacities: optional(YES_NO),
		fix_dispatch: optional(YES_NO),
		advanced_changed: optional("number"),
		custom_options: optional("number"),
		network_size: optional(NETWORK_SIZES),
	},
	run_cancelled: {},
	run_ended: {
		outcome: RUN_OUTCOMES,
		reason: optional("token"),
		duration: optional(RUN_DURATIONS),
	},
	results_exported: {
		what: EXPORTS,
		table: optional("token"),
		format: optional(EXPORT_FORMATS),
	},
	run_log_downloaded: {},
	versions_compared: { pair: COMPARE_PAIRS, from: optional(COMPARE_FROMS) },
	version_restored: {},
	welcome_completed: {
		solver: SOLVERS,
		ai_agents: AI_AGENT_STATES,
		data_folder: FOLDER_CHOICES,
		skipped: YES_NO,
	},
	welcome_step_completed: { step: WELCOME_STEPS, via: STEP_VIAS },
	gurobi_licence_added: { outcome: GUROBI_OUTCOMES, where: SETTING_PLACES },
	ai_agents_toggled: { on: YES_NO, where: SETTING_PLACES },
	mcp_setup_copied: { what: MCP_COPIES, where: SETTING_PLACES },
	newsletter_subscribed: {},
	newsletter_subscribe_failed: {
		reason: NEWSLETTER_FAILURES,
		status: optional("number"),
	},
	usage_data_turned_off: { where: SETTING_PLACES },
	usage_data_turned_on: {},
	error_shown: { type: "token" },
	last_start_failed: { stage: START_STAGES },
	components_added: {
		via: ADD_VIAS,
		grid: EDIT_GRIDS,
		from: optional(ADD_FROMS),
		component_type: "token",
		count: "number",
	},
	components_edited: {
		via: EDIT_VIAS,
		grid: optional(EDIT_GRIDS),
		component_type: "token",
		cells: "number",
	},
	components_renamed: { component_type: "token", grid: optional(EDIT_GRIDS) },
	components_removed: { component_type: "token", count: "number" },
	edit_undone: { via: UNDO_VIAS, count: "number" },
	add_method_switched: { method: ADD_METHODS },
	series_edited: {
		via: SERIES_VIAS,
		component_type: "token",
		attribute: optional("token"),
		cells: "number",
	},
	series_removed: { count: "number" },
	series_template_downloaded: {},
	custom_constraints_added: { via: CONSTRAINT_ADD_VIAS, count: "number" },
	custom_constraints_edited: { cells: "number" },
	custom_constraints_renamed: {},
	custom_constraints_removed: { count: "number" },
	component_type_opened: {
		component_type: "token",
		advanced: YES_NO,
		via: TYPE_VIAS,
	},
	advanced_types_toggled: { where: TYPE_PLACES, shown: YES_NO },
	grid_filtered: {
		grid: GRIDS,
		kind: FILTER_KINDS,
		filters: "number",
		rows_shown: "number",
		cleared: YES_NO,
	},
	changed_only_toggled: { grid: EDIT_GRIDS, on: YES_NO },
	grid_sorted: { grid: GRIDS, direction: SORT_DIRECTIONS },
	column_view_picked: { grid: GRIDS, view: COLUMN_VIEW_NAMES },
	column_picked: {
		grid: GRIDS,
		component_type: optional("token"),
		shown: "number",
		hidden: "number",
		column: optional("token"),
	},
	column_resized: { grid: GRIDS, how: RESIZE_HOWS },
	column_moved: { grid: GRIDS },
	saved_view_changed: { grid: GRIDS, action: VIEW_ACTIONS },
	card_added: { kind: CARD_KINDS, chart_type: optional(CHART_TYPES) },
	card_edited: { kind: CARD_KINDS, what: CARD_SETTINGS },
	card_resized: { kind: CARD_KINDS, via: CARD_RESIZE_VIAS },
	card_duplicated: { kind: CARD_KINDS },
	card_removed: { kind: CARD_KINDS, undone: YES_NO },
	card_reset: { kind: CARD_KINDS },
	time_window_changed: { scope: TIME_WINDOW_SCOPES, cleared: YES_NO },
	dashboard_opened: { default: YES_NO, dashboards: "number" },
	dashboard_added: {},
	dashboard_duplicated: {},
	dashboard_renamed: { via: optional(DASHBOARD_RENAME_VIAS) },
	dashboard_reordered: { via: DASHBOARD_REORDER_VIAS },
	dashboard_deleted: {},
	dashboard_delete_undone: {},
	dashboard_defaults_restored: {},
	panel_toggled: {
		panel: PANELS,
		open: YES_NO,
		from: optional(LOG_FROMS),
		run_status: optional(RUN_STATUSES),
	},
	log_used: {
		action: LOG_ACTIONS,
		level: optional(LOG_LEVELS),
		where: LOG_PLACES,
	},
	panel_resized: { panel: RESIZED_PANELS, reset: YES_NO },
	full_view_toggled: {
		open: YES_NO,
		where: FULL_VIEW_PLACES,
		via: FULL_VIEW_VIAS,
	},
	map_layers_changed: { layer: MAP_LAYERS, shown: YES_NO },
	map_legend_opened: {},
	map_filtered: {},
	theme_in_use: { theme: THEMES, shows: SHOWN_THEMES },
	theme_changed: { theme: THEMES },
	search_opened: { via: SEARCH_VIAS },
	search_result_picked: { kind: SEARCH_RESULTS },
	search_typed: { result_count: "number" },
	breadcrumb_used: { part: BREADCRUMB_PARTS },
	preview_opened: { what: PREVIEWS, from: PREVIEW_FROMS },
	activity_tray_opened: { running: "number" },
	feedback_opened: { kind: FEEDBACK_KINDS, rating: optional(RATINGS) },
	docs_opened: {},
	change_opened: { section: CHANGE_SECTIONS },
	changes_moved: {
		outcome: MOVE_OUTCOMES,
		renamed: "number",
		dropped: "number",
	},
	draft_taken_over: { from: TAKE_OVER_FROMS },
	network_renamed: {},
	network_exported: { format: "token" },
	project_described: {},
	custom_statistic_saved: {},
	custom_statistic_deleted: {},
};
