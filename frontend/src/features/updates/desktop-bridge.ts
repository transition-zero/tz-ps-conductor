export interface DesktopBridge {
	readonly updates?: object;
}

declare global {
	interface Window {
		desktop?: DesktopBridge;
	}
}

export function isInDesktopApp(): boolean {
	return window.desktop !== undefined;
}
