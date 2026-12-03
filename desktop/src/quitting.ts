import type { HeldUpdate } from "./updates.ts";

export type QuitReason = "quit" | "restart" | "move";

export interface QuitSteps {
	hold(): HeldUpdate | undefined;
	/** Asks the backend about runs, so it is called while the backend runs. */
	shouldInstall(): Promise<boolean>;
	release(): void;
	/** Moves every page off the backend to a status page. False when a page kept its
	 * own, as one does while it saves; the pages moved are then put back. */
	leavePages(message: string): Promise<boolean>;
	restorePages(): void;
	stopBackend(): Promise<void>;
	install(restart: boolean): Promise<void>;
	offerRefusedDownload(update: HeldUpdate): Promise<void>;
	showRunInProgress(version: string): Promise<void>;
	/** `app.quit()`, which `beforeQuit` then lets through. */
	exit(): void;
	log(message: string): void;
}

type Phase = "running" | "stopping" | "handing-over" | "done";

export class QuitSequence {
	#phase: Phase = "running";
	#reason: QuitReason = "quit";
	readonly #steps: QuitSteps;

	constructor(steps: QuitSteps) {
		this.#steps = steps;
	}

	get quitting(): boolean {
		return this.#phase !== "running";
	}

	/** Sets why the next quit happens; ignored once one is under way. */
	quitFor(reason: QuitReason): void {
		if (this.#phase === "running") {
			this.#reason = reason;
		}
	}

	/** For `before-quit`: true lets Electron quit. */
	beforeQuit(): boolean {
		if (this.#phase === "done") {
			return true;
		}
		if (this.#phase === "running") {
			this.#phase = "stopping";
			void this.#run();
		}
		return false;
	}

	/** Squirrel.Mac has the update and is about to quit the app itself. */
	handOver(): void {
		if (this.#phase === "handing-over") {
			this.#phase = "done";
		}
	}

	async #run(): Promise<void> {
		const reason = this.#reason;
		let update: HeldUpdate | undefined | null;
		try {
			update = await this.#prepare(reason);
		} catch (error) {
			this.#steps.restorePages();
			this.#cancel(
				`Conductor did not quit: ${error instanceof Error ? error.message : String(error)}`,
			);
			return;
		}
		if (update === null) {
			return;
		}
		try {
			await this.#steps.stopBackend();
			if (update !== undefined) {
				this.#phase = "handing-over";
				try {
					await this.#steps.install(reason === "restart");
				} catch {
					this.#phase = "stopping";
					await this.#steps.offerRefusedDownload(update);
				}
			}
		} finally {
			this.#phase = "done";
			this.#steps.exit();
		}
	}

	/** The update to install, undefined for none, or null when the quit is called off. */
	async #prepare(reason: QuitReason): Promise<HeldUpdate | undefined | null> {
		let update = reason === "move" ? undefined : this.#steps.hold();
		const left = await this.#steps.leavePages(
			update === undefined
				? "Quitting Conductor…"
				: `Installing Conductor ${update.version}…`,
		);
		if (!left) {
			this.#cancel("A page is still saving, so Conductor did not quit");
			return null;
		}
		if (update !== undefined && !(await this.#steps.shouldInstall())) {
			if (reason === "restart") {
				this.#steps.restorePages();
				this.#cancel("A run is in progress, so Conductor did not restart");
				await this.#steps.showRunInProgress(update.version);
				return null;
			}
			this.#steps.release();
			update = undefined;
		}
		return update;
	}

	#cancel(message: string): void {
		this.#steps.release();
		this.#steps.log(message);
		this.#reason = "quit";
		this.#phase = "running";
	}
}
