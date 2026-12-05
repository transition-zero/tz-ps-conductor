/** The desktop app's `DesktopNotifications` (`desktop/src/notifications.ts`). */
export interface DesktopNotifications {
	/** `true` once the person clicks it, which brings the window forward. */
	show(notice: {
		title: string;
		subtitle?: string;
		body: string;
	}): Promise<boolean>;
}
