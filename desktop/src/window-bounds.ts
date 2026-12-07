export interface Rectangle {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface SavedWindow extends Rectangle {
	fullScreen: boolean;
}

export const MINIMUM_SIZE = { width: 960, height: 600 };
const DEFAULT_SIZE = { width: 1440, height: 900 };

/** The saved bounds while they touch a display's work area; otherwise the default size
 * fitted to the primary work area, which Electron centres. */
export function windowBounds(
	saved: Rectangle | undefined,
	workAreas: readonly Rectangle[],
	primary: Rectangle,
): Partial<Rectangle> & { width: number; height: number } {
	if (
		saved !== undefined &&
		workAreas.some((area) => intersects(saved, area))
	) {
		return {
			x: saved.x,
			y: saved.y,
			width: Math.max(saved.width, MINIMUM_SIZE.width),
			height: Math.max(saved.height, MINIMUM_SIZE.height),
		};
	}
	return {
		width: Math.max(
			Math.min(DEFAULT_SIZE.width, primary.width),
			MINIMUM_SIZE.width,
		),
		height: Math.max(
			Math.min(DEFAULT_SIZE.height, primary.height),
			MINIMUM_SIZE.height,
		),
	};
}

function intersects(a: Rectangle, b: Rectangle): boolean {
	return (
		a.x < b.x + b.width &&
		b.x < a.x + a.width &&
		a.y < b.y + b.height &&
		b.y < a.y + a.height
	);
}
