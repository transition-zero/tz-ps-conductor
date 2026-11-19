import { readFileSync } from "node:fs";
import path from "node:path";
import type { Preferences } from "./preferences.ts";

/** `window.desktop.productTips` in the main window, which the web app's
 * `features/product-tips` reads. */
export interface DesktopProductTips {
	/** `undefined` until Userpilot may load. */
	token(): Promise<string | undefined>;
	onTokenChange(listener: (token: string | undefined) => void): () => void;
	/** Blocks Userpilot until the app restarts, for a page that cannot start it
	 * safely. */
	stop(): Promise<void>;
}

export const NO_USERPILOT_VARIABLE = "TZ_PS_CONDUCTOR_DESKTOP_NO_USERPILOT";

/** The desktop release workflow stamps the token into the packaged `package.json`, so a
 * local or pull request build has none. A non-empty `NO_USERPILOT_VARIABLE` withholds
 * the token from a build that has one; nothing can supply one. */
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

type Choices = Pick<Preferences, "productTips" | "productTipsNoticeShown">;

/** Userpilot loads only with a token, the setting on, and the first-run notice
 * dismissed. `onChange` hears each change to that. */
export class ProductTips {
	readonly #token: string | undefined;
	readonly #choices: Choices;
	readonly #onChange: (token: string | undefined) => void;
	#stopped = false;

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

	get token(): string | undefined {
		return !this.#stopped &&
			this.#choices.productTips &&
			this.#choices.productTipsNoticeShown
			? this.#token
			: undefined;
	}

	get needsNotice(): boolean {
		return (
			this.#token !== undefined &&
			this.#choices.productTips &&
			!this.#choices.productTipsNoticeShown
		);
	}

	/** A choice in Settings stands in for the notice, which then never shows. */
	choose(on: boolean): void {
		this.#update(() => {
			this.#choices.productTips = on;
			this.#choices.productTipsNoticeShown = true;
		});
	}

	dismissNotice(turnOff: boolean): void {
		this.#update(() => {
			if (turnOff) {
				this.#choices.productTips = false;
			}
			this.#choices.productTipsNoticeShown = true;
		});
	}

	/** Leaves the page alone: it has an SDK it must not reach Userpilot with, and a
	 * reload would lose where the user is going. */
	stop(): void {
		this.#stopped = true;
	}

	allows(url: string): boolean {
		return this.token !== undefined || !isUserpilotUrl(url);
	}

	#update(change: () => void): void {
		const before = this.token;
		change();
		if (this.token !== before) {
			this.#onChange(this.token);
		}
	}
}
