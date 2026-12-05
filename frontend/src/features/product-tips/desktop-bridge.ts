import type { DesktopNotifications } from "@/features/runs/desktop-bridge";
import type { DesktopWelcome } from "@/features/welcome/desktop-bridge";

/** The desktop app's `DesktopProductTips` (`desktop/src/product-tips.ts`). */
export interface DesktopProductTips {
	/** `undefined` until Userpilot may load. */
	token(): Promise<string | undefined>;
	onTokenChange(listener: (token: string | undefined) => void): () => void;
	/** Blocks Userpilot until the app restarts. */
	stop(): Promise<void>;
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
