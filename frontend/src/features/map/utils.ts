import {
	MAPLIBRE_MIN_ZOOM,
	TABLE_PX,
	WORLD_PX,
} from "@/features/map/constants";
import type { MapKeys, MapSection } from "@/features/map/draft-map";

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

/**
 * The smallest zoom at which one world still fills a map pane `width` pixels wide, so
 * no space is left beside it. The result stops at `MAPLIBRE_MIN_ZOOM`, which also
 * covers a pane of no width.
 * @example
 * minZoomForPaneWidth(1440); // 1.49
 * minZoomForPaneWidth(256); // -1
 */
export function minZoomForPaneWidth(width: number) {
	return Math.max(MAPLIBRE_MIN_ZOOM, Math.log2(width / WORLD_PX));
}

export function fitPadding(width: number, height: number) {
	return {
		top: Math.min(90, height * 0.12),
		bottom: Math.min(60, height * 0.18),
		left: Math.min(120, width * 0.1),
		right: Math.min(120, width * 0.1),
	};
}

// A row added in the draft and a saved row can share a key, as in a stale draft whose
// create a newer version saved too, so membership carries the origin with the key.
const token = (created: boolean, key: string) => `${created ? "+" : "="}${key}`;

export const memberOf = (keys: MapKeys, section: MapSection, drawn: string) =>
	token(keys.created(section, drawn), keys.keyOf(section, drawn));

/** Whether `members` holds a table row, a row the draft adds only as a drawn create. */
export const holdsRow = (
	members: ReadonlySet<string>,
	row: { key: string; saved?: unknown },
) => members.has(token(row.saved === undefined, row.key));

export const holdsKey = (members: ReadonlySet<string>, key: string) =>
	members.has(token(false, key)) || members.has(token(true, key));
