export interface GeneratorSpec {
	name: string;
	capacity: number;
	series?: readonly number[];
}

export interface NetworkSpec {
	project: string;
	network: string;
	timesteps: number;
	generators: readonly GeneratorSpec[];
}

// A `confirm…` method throws when the system's answer differs.
export interface DraftLockDriver {
	hasNetwork(spec: NetworkSpec): Promise<void>;
	hasRunningSolve(): Promise<void>;
	confirmSavedVersions(count: number): Promise<void>;

	opensOverview(tab: string): Promise<void>;
	opensGenerators(tab: string): Promise<void>;
	opensSeries(tab: string): Promise<void>;
	closes(tab: string): Promise<void>;
	reloads(tab: string): Promise<void>;
	hides(tab: string): Promise<void>;
	shows(tab: string): Promise<void>;

	editsCapacity(
		tab: string,
		edit: { generator: string; capacity: number },
	): Promise<void>;
	startsEditingCapacity(
		tab: string,
		edit: { generator: string; capacity: number },
	): Promise<void>;
	opensAddGeneratorPanel(tab: string): Promise<void>;
	savesVersion(tab: string): Promise<void>;
	renamesNetwork(tab: string, to: string): Promise<void>;
	startsRenamingNetwork(tab: string, to: string): Promise<void>;
	takesOver(tab: string): Promise<void>;
	startsTakingOver(tab: string): Promise<void>;
	typesARunOfSeriesValues(
		tab: string,
		values: readonly number[],
	): Promise<void>;
	startsRecordingSeriesValues(tab: string): Promise<void>;
	holdsItsNextSave(tab: string): Promise<void>;
	holdsItsNextRename(tab: string): Promise<void>;
	startsSavingVersion(tab: string): Promise<void>;
	letsItsHeldWriteFinish(tab: string): Promise<void>;

	confirmIsWriter(tab: string): Promise<void>;
	confirmIsReader(tab: string): Promise<void>;
	confirmAcknowledgedTakeOver(tab: string): Promise<void>;
	confirmTakeOverSettled(tab: string): Promise<void>;
	confirmShowsCapacity(
		tab: string,
		shown: { generator: string; capacity: number },
	): Promise<void>;
	confirmShowsDraft(tab: string, changes: number): Promise<void>;
	confirmShowsSavedVersion(tab: string, afterSaves: number): Promise<void>;
	confirmShowsStaleDraft(tab: string, changes: number): Promise<void>;
	confirmNeverShowedStaleDraft(tab: string): Promise<void>;
	confirmAddGeneratorPanelClosed(tab: string): Promise<void>;
	confirmCannotAddComponents(tab: string): Promise<void>;
	confirmCannotEditCapacity(tab: string, generator: string): Promise<void>;
	confirmCannotSaveOrDiscard(tab: string): Promise<void>;
	confirmCanAddComponents(tab: string): Promise<void>;
	confirmCanSaveOrDiscard(tab: string): Promise<void>;
	confirmDraftMovedNotCopied(tab: string): Promise<void>;
	confirmCanSelectRows(tab: string, generator: string): Promise<void>;
	confirmCanRenameNetwork(tab: string): Promise<void>;
	confirmCannotRenameNetwork(tab: string): Promise<void>;
	confirmSolveIs(tab: string, state: "enabled" | "disabled"): Promise<void>;
	confirmCancelSolveIs(
		tab: string,
		state: "enabled" | "disabled",
	): Promise<void>;
	confirmShowsNetworkName(tab: string, name: string): Promise<void>;
	confirmFollowedTheRunOfSeriesValues(
		reader: string,
		writer: string,
		values: readonly number[],
		within: number,
	): Promise<void>;
}
