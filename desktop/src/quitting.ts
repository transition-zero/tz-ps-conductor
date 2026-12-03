export type QuitReason = "quit" | "restart" | "move";

export interface QuitSteps {
	/** Asks the backend about runs, so it is called while the backend runs. */
	shouldInstall(): Promise<boolean>;
	hold(): string | undefined;
	release(): void;
	/** Moves every page off the backend to a status page. False when a page kept its
	 * own, as one does while it saves; that page is left as it was. */
	leavePages(message: string): Promise<boolean>;
	stopBackend(): Promise<void>;
	install(restart: boolean): Promise<void>;
	offerRefusedDownload(version: string): Promise<void>;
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

	/** For `before-quit`: whether Electron may quit now. Otherwise the first call stops
	 * the backend, installs any held update, and quits. */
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
		const version =
			reason !== "move" && (await this.#steps.shouldInstall())
				? this.#steps.hold()
				: undefined;
		const left = await this.#steps.leavePages(
			version === undefined
				? "Quitting Conductor…"
				: `Installing Conductor ${version}…`,
		);
		if (!left) {
			this.#steps.release();
			this.#steps.log("A page is still saving, so Conductor did not quit");
			this.#reason = "quit";
			this.#phase = "running";
			return;
		}
		try {
			await this.#steps.stopBackend();
			if (version !== undefined) {
				this.#phase = "handing-over";
				try {
					await this.#steps.install(reason === "restart");
				} catch {
					await this.#steps.offerRefusedDownload(version);
				}
			}
		} finally {
			this.#phase = "done";
			this.#steps.exit();
		}
	}
}
