import type {
	MapGeoJSONFeature,
	MapLayerMouseEvent,
	MapRef,
	Point,
} from "@vis.gl/react-maplibre";
import { type RefObject, useRef, useState } from "react";
import { BUBBLE_ZOOM_STEPS } from "@/features/map/constants";
import type { drawZoom } from "@/features/map/draw-zoom";
import {
	CLICKABLE,
	INTERACTIVE,
	pickAt,
	readHits,
} from "@/features/map/map-hits";
import type { MapMenuTarget } from "@/features/map/map-menu";
import type { MapHover } from "@/features/map/map-tooltip";
import { type Network, selectionOf } from "@/features/map/network";
import type { Selection } from "@/features/map/selection";

export function useMapPointer({
	map,
	pane,
	network,
	drawn,
	lit,
	onEmpty,
	onChoose,
}: {
	map: RefObject<MapRef | null>;
	pane: RefObject<HTMLDivElement | null>;
	network: Network;
	drawn: ReturnType<typeof drawZoom>;
	lit: ReadonlySet<string> | null;
	onEmpty: () => void;
	onChoose: (next: Selection) => void;
}) {
	const [hover, setHover] = useState<
		(MapHover & { drawn: ReturnType<typeof drawZoom> }) | null
	>(null);
	const pointer = useRef<Point | null>(null);
	const moved = useRef(false);
	const [menu, setMenu] = useState<{
		open: boolean;
		target: MapMenuTarget | null;
	}>({ open: false, target: null });
	const live = hover?.drawn === drawn ? hover : null;
	const hoverAt = (point: Point, features: MapGeoJSONFeature[]) => {
		const hit = readHits(drawn, features);
		setHover(
			hit === undefined
				? null
				: {
						layer: hit.layer,
						properties: hit.properties,
						x: point.x,
						y: point.y,
						width: pane.current?.clientWidth ?? 0,
						height: pane.current?.clientHeight ?? 0,
						drawn,
					},
		);
	};
	const readAt = (point: Point) => {
		const ref = map.current;
		if (ref === null) return;
		hoverAt(
			point,
			ref.queryRenderedFeatures(point, {
				layers: INTERACTIVE.filter((id) => ref.getLayer(id)),
			}),
		);
	};
	const spotOf = (hit: {
		layer: string;
		properties: Record<string, unknown>;
	}) =>
		hit.layer === "buses" || hit.layer === "bus-dots"
			? network.spotById.get(String(hit.properties.name ?? ""))
			: undefined;
	const zoomInto = (bubble: MapGeoJSONFeature) => {
		const ref = map.current;
		const expansion = bubble.properties.expansion;
		const now = ref?.getZoom() ?? 0;
		if (
			ref === null ||
			bubble.geometry.type !== "Point" ||
			typeof expansion !== "number" ||
			expansion <= now
		)
			return;
		ref.easeTo({
			center: bubble.geometry.coordinates as [number, number],
			zoom: Math.min(expansion, now + BUBBLE_ZOOM_STEPS),
		});
	};
	const menuAt = (event: Event | undefined): MapMenuTarget | null => {
		const rect = map.current?.getContainer().getBoundingClientRect();
		const point =
			event && "touches" in event
				? (event as TouchEvent).touches[0]
				: (event as MouseEvent | undefined);
		if (point === undefined || rect === undefined) return null;
		const at = { x: point.clientX, y: point.clientY };
		const picked = pickAt(map.current, drawn, [
			at.x - rect.left,
			at.y - rect.top,
		]);
		if (picked === null || "merged" in picked || "stale" in picked) return null;
		if ("bubble" in picked)
			return {
				at,
				kind: "bubble",
				title: network.format.buses(Number(picked.bubble.properties.buses)),
				onZoom: () => zoomInto(picked.bubble),
			};
		const spot = spotOf(picked.hit);
		if (spot && spot.names.length > 1)
			return {
				at,
				kind: "spot",
				names: spot.names,
				title: network.format.buses(spot.names.length),
			};
		const selection = selectionOf(
			network,
			picked.hit.layer,
			picked.hit.properties,
			lit,
		);
		return selection && { at, kind: "component", selection };
	};
	return {
		live,
		menu,
		cursor: live && CLICKABLE.has(live.layer) ? "pointer" : undefined,
		rehover: () => {
			if (pointer.current !== null) readAt(pointer.current);
		},
		onMenuOpenChange: (open: boolean, details: { event?: Event }) => {
			if (!open) setMenu((was) => ({ ...was, open: false }));
			else {
				const touch = details.event && "touches" in details.event;
				const target = touch && moved.current ? null : menuAt(details.event);
				if (target) setMenu({ open: true, target });
			}
		},
		onTouchStart: () => {
			moved.current = false;
		},
		mapEvents: {
			onMouseMove: (event: MapLayerMouseEvent) => {
				const dragging = event.originalEvent.buttons !== 0;
				pointer.current = dragging ? null : event.point;
				if (dragging || map.current?.isMoving()) setHover(null);
				else hoverAt(event.point, event.features ?? []);
			},
			onMouseDown: () => {
				pointer.current = null;
				setHover(null);
			},
			onMouseUp: (event: MapLayerMouseEvent) => {
				const released = event.originalEvent.buttons === 0;
				pointer.current = released ? event.point : null;
				if (released && !map.current?.isMoving()) readAt(event.point);
			},
			onMouseOut: () => {
				pointer.current = null;
				setHover(null);
			},
			onMoveStart: () => {
				moved.current = true;
				setHover(null);
			},
			onClick: (event: MapLayerMouseEvent) => {
				const picked = pickAt(map.current, drawn, event.point);
				if (picked === null) {
					onEmpty();
					return;
				}
				if ("merged" in picked || "stale" in picked) return;
				if ("bubble" in picked) {
					zoomInto(picked.bubble);
					return;
				}
				const spot = spotOf(picked.hit);
				if (spot && spot.names.length > 1) {
					const target = menuAt(event.originalEvent);
					if (target) setMenu({ open: true, target });
					return;
				}
				const next = selectionOf(
					network,
					picked.hit.layer,
					picked.hit.properties,
					lit,
				);
				if (next !== null) onChoose(next);
			},
		},
	};
}
