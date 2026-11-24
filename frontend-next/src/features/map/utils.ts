import { TABLE_PX } from "@/features/map/constants";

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
