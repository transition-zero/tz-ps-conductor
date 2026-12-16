type NoticeRun = { project: string; name: string; id: string };

/** The desktop app's `DesktopNotifications` (`desktop/src/notifications.ts`). */
export interface DesktopNotifications {
	/** Clicking it brings the window forward on the run's Solve page, through `onOpen`. */
	show(notice: { title: string; body: string; run: NoticeRun }): Promise<void>;
	onOpen(listener: (run: NoticeRun) => void): () => void;
}
