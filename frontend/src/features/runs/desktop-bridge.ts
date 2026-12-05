/** The desktop app's `DesktopNotifications` (`desktop/src/notifications.ts`). */
export interface DesktopNotifications {
	/** Clicking it brings the window forward on the run's Solve page. */
	show(notice: {
		title: string;
		body: string;
		run: { project: string; name: string; id: string };
	}): Promise<void>;
}
