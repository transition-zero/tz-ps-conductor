import { readFileSync } from "node:fs";
import path from "node:path";
import type { Preferences } from "./preferences.ts";
import {
	BackendCrashedError,
	BackendStartError,
	RootInUseError,
} from "./supervisor.ts";

/** `window.desktop.productTips` in the main window, which the web app's
 * `features/product-tips` reads. */
export interface DesktopProductTips {
	/** `undefined` until Userpilot may load. */
	token(): Promise<string | undefined>;
	onTokenChange(listener: (token: string | undefined) => void): () => void;
	/** Blocks Userpilot until the app restarts, for a page that cannot start it
	 * safely. */
	stop(): Promise<void>;
	/** How the start before this one failed, if it did; answered once per session. */
	takeStartFailure(): Promise<StartStage | undefined>;
}

const START_STAGES = ["backend_exit", "backend_timeout", "other"] as const;
export type StartStage = (typeof START_STAGES)[number];

export function isStartStage(value: unknown): value is StartStage {
	return START_STAGES.includes(value as StartStage);
}

/** `undefined` for another Conductor holding the data folder, which is not a failure
 * of this one. */
export function startStage(error: Error): StartStage | undefined {
	if (error instanceof RootInUseError) {
		return undefined;
	}
	if (error instanceof BackendCrashedError) {
		return error.timedOut ? "backend_timeout" : "backend_exit";
	}
	return error instanceof BackendStartError && error.exit !== undefined
		? "backend_exit"
		: "other";
}

export const NO_USERPILOT_VARIABLE = "TZ_PS_CONDUCTOR_DESKTOP_NO_USERPILOT";

/** The desktop release workflow stamps the token into the packaged `package.json`, so a
 * local, pull request or nightly build has none. A non-empty `NO_USERPILOT_VARIABLE`
 * withholds the token from a build that has one; nothing can supply one. */
export function readUserpilotToken(
	appPath: string,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	if (env[NO_USERPILOT_VARIABLE]) {
		return undefined;
	}
	try {
		const { userpilotToken } = JSON.parse(
			readFileSync(path.join(appPath, "package.json"), "utf8"),
		) as { userpilotToken?: unknown };
		return typeof userpilotToken === "string" && userpilotToken !== ""
			? userpilotToken
			: undefined;
	} catch {
		return undefined;
	}
}

export function isUserpilotUrl(url: string): boolean {
	try {
		const { hostname } = new URL(url);
		return hostname === "userpilot.io" || hostname.endsWith(".userpilot.io");
	} catch {
		return false;
	}
}

type Choices = Pick<Preferences, "productTips" | "lastStartFailure">;

/** Userpilot loads only with a token and the setting on. `onChange` hears each change
 * to that. */
export class ProductTips {
	readonly #token: string | undefined;
	readonly #choices: Choices;
	readonly #onChange: (token: string | undefined) => void;
	#stopped = false;
	#startFailure: StartStage | undefined;
	#stagedForLaunch: boolean | undefined;

	constructor(
		token: string | undefined,
		choices: Choices,
		onChange: (token: string | undefined) => void,
	) {
		this.#token = token;
		this.#choices = choices;
		this.#onChange = onChange;
	}

	get isOn(): boolean {
		return this.#choices.productTips;
	}

	get hasToken(): boolean {
		return this.#token !== undefined;
	}

	get token(): string | undefined {
		return !this.#stopped && this.#choices.productTips
			? this.#token
			: undefined;
	}

	/** Stages the choice the next backend launch reads, for an apply that restarts the
	 * backend to give it that choice before `choose` keeps it. */
	stageForLaunch(on: boolean): void {
		this.#stagedForLaunch = on;
	}

	dropStagedForLaunch(): void {
		this.#stagedForLaunch = undefined;
	}

	/** The staged choice, or the saved one when none is staged. One staged choice reaches
	 * one launch, so a launch an apply did not reach, such as the one a rollback starts,
	 * reads the saved choice. */
	takeChoiceForLaunch(): boolean {
		const staged = this.#stagedForLaunch;
		this.#stagedForLaunch = undefined;
		return staged ?? this.#choices.productTips;
	}

	choose(on: boolean): void {
		const before = this.token;
		this.#choices.productTips = on;
		if (this.token !== before) {
			this.#onChange(this.token);
		}
	}

	/** Leaves the page alone: it has an SDK it must not reach Userpilot with, and a
	 * reload would lose where the user is going. */
	stop(): void {
		this.#stopped = true;
	}

	/** Kept until the next start succeeds, since nothing can be sent before then. */
	startFailed(error: Error): void {
		const stage = startStage(error);
		if (stage === undefined) {
			return;
		}
		try {
			this.#choices.lastStartFailure = stage;
		} catch {}
	}

	startSucceeded(): void {
		const stage = this.#choices.lastStartFailure;
		if (stage === undefined) {
			return;
		}
		this.#startFailure = stage;
		try {
			this.#choices.lastStartFailure = undefined;
		} catch {}
	}

	takeStartFailure(): StartStage | undefined {
		const stage = this.#startFailure;
		this.#startFailure = undefined;
		return stage;
	}

	allows(url: string): boolean {
		return this.token !== undefined || !isUserpilotUrl(url);
	}
}
