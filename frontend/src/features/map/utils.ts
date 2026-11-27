import { TABLE_PX } from "@/features/map/constants";

/**
 * Where a table dragged to `px` settles: closed back to Map below the closing height,
 * otherwise kept at that height.
 * @example
 * settleTable(120); // { split: false, height: 260 }
 * settleTable(311.6); // { height: 312 }
 */
export function settleTable(px: number) {
	return px < TABLE_PX.close
		? { split: false, height: TABLE_PX.default }
		: { height: Math.round(px) };
}

export function fitPadding(width: number, height: number) {
	return {
		top: Math.min(90, height * 0.12),
		bottom: Math.min(60, height * 0.18),
		left: Math.min(120, width * 0.1),
		right: Math.min(120, width * 0.1),
	};
}
