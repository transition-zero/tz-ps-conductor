import {
	type HeldUpdate,
	type InstallCheck,
	InstallFailed,
	type InstallFailure,
} from "./updates.ts";

export interface QuitSteps {
	hold(): HeldUpdate | undefined;
	/** Asks the backend about runs, so it is called while the backend runs. */
	checkInstall(): Promise<InstallCheck>;
	release(): void;
	/** Moves every page off the backend to a status page. False when a page kept its
	 * own, as one does while it saves. */
	leavePages(message: string): Promise<boolean>;
	showStatus(message: string): void;
	/** Puts the pages back on the backend, opening a window if none is left. */
	restorePages(): void;
	stopBackend(): Promise<void>;
	install(restart: boolean): Promise<void>;
	showInstallFailed(update: HeldUpdate, failure: InstallFailure): Promise<void>;
	showRunInProgress(version: string): Promise<void>;
	/** Asks whether to install although the runs could not be counted. */
	askInstallAnyway(version: string): Promise<boolean>;
	/** `app.relaunch()`: the app starts again once it has exited. */
	relaunch(): void;
	/** `app.quit()`, which `beforeQuit` then lets through. */
	exit(): void;
	log(message: string): void;
}

const QUITTING = "Quitting Conductor…";

export class QuitSequence {
	#phase: "running" | "stopping" | "done" = "running";
	#restart = false;
	readonly #steps: QuitSteps;

	constructor(steps: QuitSteps) {
		this.#steps = steps;
	}

	get quitting(): boolean {
		return this.#phase !== "running";
	}

	/** False, changing nothing, once a quit is under way. */
	restartAfterQuit(): boolean {
		if (this.#phase !== "running") {
			return false;
		}
		this.#restart = true;
		return true;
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

	async #run(): Promise<void> {
		const restart = this.#restart;
		let update: HeldUpdate | undefined | null;
		try {
			update = await this.#prepare(restart);
		} catch (error) {
			this.#cancel(
				`Conductor did not quit: ${error instanceof Error ? error.message : String(error)}`,
			);
			this.#steps.restorePages();
			return;
		}
		if (update === null) {
			return;
		}
		try {
			await this.#steps.stopBackend();
			if (update !== undefined) {
				// From here any quit goes through.
				this.#phase = "done";
				try {
					await this.#steps.install(restart);
				} catch (error) {
					this.#steps.showStatus(QUITTING);
					try {
						await this.#steps.showInstallFailed(
							update,
							error instanceof InstallFailed ? error.failure : "failed",
						);
					} catch (failure) {
						this.#steps.log(
							`The install failure could not be shown: ${failure instanceof Error ? failure.message : String(failure)}`,
						);
					}
					if (restart) {
						this.#steps.relaunch();
					}
				}
			}
		} finally {
			this.#phase = "done";
			this.#steps.exit();
		}
	}

	/** The update to install, undefined for none, or null when the quit is called off. */
	async #prepare(restart: boolean): Promise<HeldUpdate | undefined | null> {
		const update = this.#steps.hold();
		const left = await this.#steps.leavePages(
			update === undefined
				? QUITTING
				: `Installing Conductor ${update.version}…`,
		);
		if (!left) {
			this.#cancel("A page is still saving, so Conductor did not quit");
			this.#steps.restorePages();
			return null;
		}
		if (update === undefined) {
			return undefined;
		}
		const check = await this.#steps.checkInstall();
		if (
			check === "install" ||
			(restart &&
				check === "unchecked" &&
				(await this.#steps.askInstallAnyway(update.version)))
		) {
			return update;
		}
		if (restart && check !== "nothing") {
			this.#cancel("Conductor did not restart");
			this.#steps.restorePages();
			if (check === "running") {
				await this.#steps.showRunInProgress(update.version);
			}
			return null;
		}
		this.#steps.release();
		this.#steps.showStatus(QUITTING);
		return undefined;
	}

	#cancel(message: string): void {
		this.#restart = false;
		this.#phase = "running";
		this.#steps.release();
		this.#steps.log(message);
	}
}
