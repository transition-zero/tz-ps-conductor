import { aliasesForScenario } from "./alias";
import type { DraftLockDriver, GeneratorSpec } from "./driver";

const GENERATOR = "Z1 gas";
const HOURS_IN_A_YEAR = 8_760;
const TYPED_RUN = Array.from({ length: 15 }, (_, at) => (51 + at) / 100);

export type TabName = "first" | "second" | "third";

class NetworkDsl {
	constructor(
		private readonly driver: DraftLockDriver,
		private readonly alias: (name: string) => string,
	) {}

	exists({
		generators = [
			{ name: GENERATOR, capacity: 1600 },
			{ name: "Z2 gas", capacity: 900 },
		],
		timesteps = 2,
	}: {
		generators?: readonly GeneratorSpec[];
		timesteps?: number;
	} = {}) {
		return this.driver.hasNetwork({
			project: this.alias("project"),
			network: "zonal",
			timesteps,
			generators,
		});
	}

	existsWithAYearLongSeries() {
		return this.exists({
			timesteps: HOURS_IN_A_YEAR,
			generators: [
				{
					name: "Z1 wind",
					capacity: 900,
					series: Array.from(
						{ length: HOURS_IN_A_YEAR },
						(_, at) => (at % 100) / 100,
					),
				},
			],
		});
	}

	hasRunningSolve() {
		return this.driver.hasRunningSolve();
	}

	confirmSavedVersions(count: number) {
		return this.driver.confirmSavedVersions(count);
	}
}

export class TabDsl {
	constructor(
		private readonly driver: DraftLockDriver,
		private readonly name: TabName,
	) {}

	opensOverview() {
		return this.driver.opensOverview(this.name);
	}

	opensGenerators() {
		return this.driver.opensGenerators(this.name);
	}

	opensSeries() {
		return this.driver.opensSeries(this.name);
	}

	closes() {
		return this.driver.closes(this.name);
	}

	reloads() {
		return this.driver.reloads(this.name);
	}

	hides() {
		return this.driver.hides(this.name);
	}

	shows() {
		return this.driver.shows(this.name);
	}

	editsCapacity({
		generator = GENERATOR,
		to,
	}: {
		generator?: string;
		to: number;
	}) {
		return this.driver.editsCapacity(this.name, { generator, capacity: to });
	}

	startsEditingCapacity({
		generator = GENERATOR,
		to,
	}: {
		generator?: string;
		to: number;
	}) {
		return this.driver.startsEditingCapacity(this.name, {
			generator,
			capacity: to,
		});
	}

	opensAddGeneratorPanel() {
		return this.driver.opensAddGeneratorPanel(this.name);
	}

	savesVersion() {
		return this.driver.savesVersion(this.name);
	}

	renamesNetwork({ to }: { to: string }) {
		return this.driver.renamesNetwork(this.name, to);
	}

	startsRenamingNetwork({ to }: { to: string }) {
		return this.driver.startsRenamingNetwork(this.name, to);
	}

	takesOver() {
		return this.driver.takesOver(this.name);
	}

	startsTakingOver() {
		return this.driver.startsTakingOver(this.name);
	}

	typesARunOfSeriesValues() {
		return this.driver.typesARunOfSeriesValues(this.name, TYPED_RUN);
	}

	startsRecordingSeriesValues() {
		return this.driver.startsRecordingSeriesValues(this.name);
	}

	holdsItsNextSave() {
		return this.driver.holdsItsNextSave(this.name);
	}

	holdsItsNextRename() {
		return this.driver.holdsItsNextRename(this.name);
	}

	startsSavingVersion() {
		return this.driver.startsSavingVersion(this.name);
	}

	letsItsHeldWriteFinish() {
		return this.driver.letsItsHeldWriteFinish(this.name);
	}

	confirmIsWriter() {
		return this.driver.confirmIsWriter(this.name);
	}

	confirmIsReader() {
		return this.driver.confirmIsReader(this.name);
	}

	confirmAcknowledgedTakeOver() {
		return this.driver.confirmAcknowledgedTakeOver(this.name);
	}

	confirmTakeOverSettled() {
		return this.driver.confirmTakeOverSettled(this.name);
	}

	confirmShowsCapacity({
		generator = GENERATOR,
		capacity,
	}: {
		generator?: string;
		capacity: number;
	}) {
		return this.driver.confirmShowsCapacity(this.name, { generator, capacity });
	}

	confirmShowsDraft({ changes }: { changes: number }) {
		return this.driver.confirmShowsDraft(this.name, changes);
	}

	confirmShowsSavedVersion({ afterSaves }: { afterSaves: number }) {
		return this.driver.confirmShowsSavedVersion(this.name, afterSaves);
	}

	confirmShowsStaleDraft({ changes }: { changes: number }) {
		return this.driver.confirmShowsStaleDraft(this.name, changes);
	}

	confirmNeverShowedStaleDraft() {
		return this.driver.confirmNeverShowedStaleDraft(this.name);
	}

	confirmAddGeneratorPanelClosed() {
		return this.driver.confirmAddGeneratorPanelClosed(this.name);
	}

	confirmCannotAddComponents() {
		return this.driver.confirmCannotAddComponents(this.name);
	}

	confirmCannotEditCapacity({ generator = GENERATOR } = {}) {
		return this.driver.confirmCannotEditCapacity(this.name, generator);
	}

	confirmCannotSaveOrDiscard() {
		return this.driver.confirmCannotSaveOrDiscard(this.name);
	}

	confirmCanAddComponents() {
		return this.driver.confirmCanAddComponents(this.name);
	}

	confirmCanSaveOrDiscard() {
		return this.driver.confirmCanSaveOrDiscard(this.name);
	}

	confirmDraftMovedNotCopied() {
		return this.driver.confirmDraftMovedNotCopied(this.name);
	}

	confirmCanSelectRows({ generator = GENERATOR } = {}) {
		return this.driver.confirmCanSelectRows(this.name, generator);
	}

	confirmCanRenameNetwork() {
		return this.driver.confirmCanRenameNetwork(this.name);
	}

	confirmCannotRenameNetwork() {
		return this.driver.confirmCannotRenameNetwork(this.name);
	}

	confirmSolveIs(state: "enabled" | "disabled") {
		return this.driver.confirmSolveIs(this.name, state);
	}

	confirmCancelSolveIs(state: "enabled" | "disabled") {
		return this.driver.confirmCancelSolveIs(this.name, state);
	}

	confirmShowsNetworkName(name: string) {
		return this.driver.confirmShowsNetworkName(this.name, name);
	}

	confirmFollowedTheRunOfSeriesValues({
		writer,
		within,
	}: {
		writer: TabDsl;
		within: number;
	}) {
		return this.driver.confirmFollowedTheRunOfSeriesValues(
			this.name,
			writer.name,
			TYPED_RUN,
			within,
		);
	}
}

export class Dsl {
	readonly network: NetworkDsl;
	private readonly tabs = new Map<TabName, TabDsl>();

	constructor(private readonly driver: DraftLockDriver) {
		this.network = new NetworkDsl(driver, aliasesForScenario());
	}

	tab(name: TabName) {
		let tab = this.tabs.get(name);
		if (tab === undefined) {
			tab = new TabDsl(this.driver, name);
			this.tabs.set(name, tab);
		}
		return tab;
	}
}
