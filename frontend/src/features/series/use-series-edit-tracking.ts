import { useCallback, useEffect, useRef } from "react";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";

type SeriesEdit = UsageEvents["series_edited"];

type Pending = { edit: SeriesEdit; timer: ReturnType<typeof setTimeout> };

// Long enough to take a run of typed cells as one edit.
const SETTLE_MS = 1000;

const sameSeries = (a: SeriesEdit, b: SeriesEdit) =>
	a.via === b.via &&
	a.component_type === b.component_type &&
	a.attribute === b.attribute;

function send(pending: { current: Pending | null }) {
	const held = pending.current;
	if (held === null) return;
	clearTimeout(held.timer);
	pending.current = null;
	track("series_edited", held.edit);
}

/**
 * Counts each edit into one `series_edited`, sent once edits of the same series the same
 * way stop for a moment, or as the caller unmounts; an edit of another series or way
 * sends the one before at once.
 */
export function useSeriesEditTracking() {
	const pending = useRef<Pending | null>(null);
	useEffect(() => () => send(pending), []);
	return useCallback((edit: SeriesEdit) => {
		if (edit.cells === 0) return;
		const held = pending.current;
		if (held !== null && !sameSeries(held.edit, edit)) send(pending);
		const before = pending.current;
		if (before !== null) clearTimeout(before.timer);
		pending.current = {
			edit: { ...edit, cells: (before?.edit.cells ?? 0) + edit.cells },
			timer: setTimeout(() => send(pending), SETTLE_MS),
		};
	}, []);
}
