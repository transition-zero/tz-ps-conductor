import type { ProductTips } from "../product-tips.ts";
import type { SaveResult } from "./bridge.ts";

/** The outcomes that leave the backend starting on the staged choice, or starting on it
 * once the solves finish. */
const KEPT_BY: ReadonlySet<SaveResult["outcome"]> = new Set([
	"applied",
	"waiting",
	"stopped",
]);

/** The usage-data choice the Settings page stages for the launch a save's restart runs.
 * The restart is what gives the backend the choice, so a save that does not restart, and
 * a save that throws, leave the saved choice as it was. */
export class StagedTips {
	#staged: boolean | undefined;
	readonly #productTips: Pick<
		ProductTips,
		"choose" | "stageForLaunch" | "dropStagedForLaunch"
	>;

	constructor(
		productTips: Pick<
			ProductTips,
			"choose" | "stageForLaunch" | "dropStagedForLaunch"
		>,
	) {
		this.#productTips = productTips;
	}

	stage(on: boolean): void {
		this.#staged = on;
		this.#productTips.stageForLaunch(on);
	}

	/** Answers what the save answered, once the staged choice is kept or dropped. */
	async settle(save: Promise<SaveResult>): Promise<SaveResult> {
		let result: SaveResult;
		try {
			result = await save;
		} catch (error) {
			this.#drop();
			throw error;
		}
		if (this.#staged !== undefined) {
			if (KEPT_BY.has(result.outcome)) {
				this.#productTips.choose(this.#staged);
			} else {
				this.#productTips.dropStagedForLaunch();
			}
			this.#staged = undefined;
		}
		return result;
	}

	#drop(): void {
		if (this.#staged === undefined) {
			return;
		}
		this.#productTips.dropStagedForLaunch();
		this.#staged = undefined;
	}
}
