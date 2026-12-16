import type { DesktopNotifications } from "@/features/runs/desktop-bridge";
import type { DesktopWelcome } from "@/features/welcome/desktop-bridge";
import type { UsageEvents } from "./events";

/** The desktop app's `DesktopProductTips` (`desktop/src/product-tips.ts`). */
export interface DesktopProductTips {
	/** `undefined` until Userpilot may load. */
	token(): Promise<string | undefined>;
	onTokenChange(listener: (token: string | undefined) => void): () => void;
	/** Blocks Userpilot until the app restarts. */
	stop(): Promise<void>;
	/** How the start before this one failed, if it did; answered once per session.
	 * Absent from a desktop build older than it. */
	takeStartFailure?(): Promise<
		UsageEvents["last_start_failed"]["stage"] | undefined
	>;
}

declare global {
	interface Window {
		desktop?: {
			/** Absent from a desktop build older than its product tips. */
			readonly productTips?: DesktopProductTips;
			readonly welcome?: DesktopWelcome;
			/** Absent from a desktop build older than its notifications. */
			readonly notifications?: DesktopNotifications;
		};
	}
}
