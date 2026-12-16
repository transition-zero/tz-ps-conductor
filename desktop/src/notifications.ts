/** `window.desktop.notifications` in the main window, which the web app's
 * `features/runs` calls when a solve ends while the window is unfocused. */
export interface DesktopNotifications {
	/** Clicking it brings the window forward on the run's Solve page: through `onOpen`
	 * when the window already shows Conductor, else by loading that page. */
	show(notice: Notice): Promise<void>;
	onOpen(listener: (run: Notice["run"]) => void): () => void;
}

export interface Notice {
	title: string;
	body: string;
	run: { project: string; name: string; id: string };
}

export function parseNotice(value: unknown): Notice | undefined {
	if (typeof value !== "object" || value === null) {
		return undefined;
	}
	const { title, body, run } = value as Record<string, unknown>;
	if (
		typeof title !== "string" ||
		typeof body !== "string" ||
		typeof run !== "object" ||
		run === null
	) {
		return undefined;
	}
	const { project, name, id } = run as Record<string, unknown>;
	if (
		typeof project !== "string" ||
		typeof name !== "string" ||
		typeof id !== "string"
	) {
		return undefined;
	}
	return { title, body, run: { project, name, id } };
}

export function solvePath({ project, name, id }: Notice["run"]): string {
	return `/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(name)}/solve?${new URLSearchParams({ run: id })}`;
}
