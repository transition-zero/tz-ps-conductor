import type { MessageBoxOptions } from "electron";
import type { InstallProgress, InstallResult } from "./gurobi.ts";
import type { GurobiInstall } from "./settings-window/bridge.ts";
import type { SettingsController } from "./settings-window/controller.ts";

/** The native dialogs and progress target of the window that asked. */
export interface GurobiPrompts {
	/** A native message box; resolves the index of the button pressed. */
	ask(options: MessageBoxOptions): Promise<number>;
	/** `undefined` when cancelled, or when the window has closed. */
	chooseLicence(): Promise<string | undefined>;
	onProgress(progress: InstallProgress, licenceFile?: string): void;
}

type GurobiControl = Pick<
	SettingsController,
	"gurobiTerms" | "gurobiLicenceError" | "installGurobi" | "updateGurobi"
>;

/** Adds or updates Gurobi for any window, one install at a time. */
export class GurobiAdder {
	readonly #controller: GurobiControl;
	#installing:
		| { readonly owner: object; readonly abort: AbortController }
		| undefined;

	constructor(controller: GurobiControl) {
		this.#controller = controller;
	}

	async add(owner: object, prompts: GurobiPrompts): Promise<GurobiInstall> {
		const terms = this.#controller.gurobiTerms();
		if (terms === undefined) {
			return {
				outcome: "refused",
				message: "Gurobi cannot be added on this computer",
			};
		}
		const response = await prompts.ask({
			type: "question",
			message: "Add Gurobi?",
			detail: terms,
			buttons: ["Cancel", "Choose licence file…"],
			defaultId: 1,
			cancelId: 0,
		});
		if (response !== 1) {
			return { outcome: "cancelled" };
		}
		const licenceFile = await prompts.chooseLicence();
		if (licenceFile === undefined) {
			return { outcome: "cancelled" };
		}
		const refusal = this.#controller.gurobiLicenceError(licenceFile);
		if (refusal !== undefined) {
			return { outcome: "refused", message: refusal };
		}
		const result = await this.#install(owner, (signal) =>
			this.#controller.installGurobi(
				(progress) => prompts.onProgress(progress, licenceFile),
				signal,
			),
		);
		return result.outcome === "installed" ? { ...result, licenceFile } : result;
	}

	update(
		owner: object,
		onProgress: (progress: InstallProgress) => void,
	): Promise<GurobiInstall> {
		return this.#install(owner, (signal) =>
			this.#controller.updateGurobi(onProgress, signal),
		);
	}

	/** Stops the install only when `owner` started it. */
	cancel(owner: object): void {
		if (this.#installing?.owner === owner) {
			this.#installing.abort.abort();
		}
	}

	async #install(
		owner: object,
		run: (signal: AbortSignal) => Promise<InstallResult>,
	): Promise<GurobiInstall> {
		if (this.#installing !== undefined) {
			return {
				outcome: "refused",
				message: "Gurobi is already being installed",
			};
		}
		const abort = new AbortController();
		this.#installing = { owner, abort };
		try {
			return await run(abort.signal);
		} finally {
			this.#installing = undefined;
		}
	}
}
