/** `window.desktop.notifications` in the main window, which the web app's
 * `features/runs` calls when a solve ends while the window is unfocused. */
export interface DesktopNotifications {
	/** Resolves `true` once the person clicks it, which brings the window forward, and
	 * `false` when it closes unclicked or cannot show. */
	show(notice: Notice): Promise<boolean>;
}

export interface Notice {
	title: string;
	/** macOS alone shows it. */
	subtitle?: string;
	body: string;
}

export function parseNotice(value: unknown): Notice | undefined {
	if (typeof value !== "object" || value === null) {
		return undefined;
	}
	const { title, subtitle, body } = value as Record<string, unknown>;
	if (
		typeof title !== "string" ||
		typeof body !== "string" ||
		(subtitle !== undefined && typeof subtitle !== "string")
	) {
		return undefined;
	}
	return subtitle === undefined ? { title, body } : { title, subtitle, body };
}
