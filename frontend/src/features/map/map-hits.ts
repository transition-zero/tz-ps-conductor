import type { MapGeoJSONFeature, MapRef } from "@vis.gl/react-maplibre";
import type { PointLike } from "maplibre-gl";
import { type drawZoom, holds } from "@/features/map/draw-zoom";

type Role = {
	hoverAs?: string;
	band?: boolean;
	point?: boolean;
	aboveBubbles?: boolean;
	clickable?: boolean;
};

const ROLES = {
	"ghost-branches": {},
	"ghost-buses": {},
	"ghost-markers": {},
	"merged-lines": { hoverAs: "merged-hits" },
	"merged-hits": { band: true },
	"branch-lines": { hoverAs: "branch-hits" },
	"branch-hits": { band: true, clickable: true },
	"link-lines": { hoverAs: "link-hits" },
	"link-hits": { band: true, clickable: true },
	"transformer-symbols": { hoverAs: "branch-hits" },
	"link-arrows": { hoverAs: "link-hits" },
	"result-casings": {},
	"result-lines": {},
	"result-link-casings": {},
	"result-links": {},
	"flow-dots-forward": {},
	"flow-dots-backward": {},
	"flow-arrows": {},
	"bus-dots": { point: true, clickable: true },
	"bus-dot-labels": { hoverAs: "bus-dots" },
	buses: { point: true, clickable: true },
	markers: { point: true, clickable: true },
	bubbles: { clickable: true },
	"bubble-counts": {},
	"branch-selection": {
		hoverAs: "branch-hits",
		band: true,
		aboveBubbles: true,
	},
	"branch-selected": { hoverAs: "branch-hits", aboveBubbles: true },
	"link-selection": { hoverAs: "link-hits", band: true, aboveBubbles: true },
	"link-selected": { hoverAs: "link-hits", aboveBubbles: true },
	"transformer-symbols-selected": {
		hoverAs: "branch-hits",
		aboveBubbles: true,
	},
	"link-arrows-selected": { hoverAs: "link-hits", aboveBubbles: true },
	"bus-dots-kept": { hoverAs: "bus-dots", aboveBubbles: true },
	"bus-dot-labels-kept": { hoverAs: "bus-dots", aboveBubbles: true },
	"bus-kept": { hoverAs: "buses", aboveBubbles: true },
	"bus-hover": { aboveBubbles: true },
	"bus-selection": { hoverAs: "buses", aboveBubbles: true },
	"markers-kept": { hoverAs: "markers", aboveBubbles: true },
	"marker-marks-kept": { aboveBubbles: true },
	"marker-marks": {},
	"marker-ring": {},
} as const satisfies Record<string, Role>;

export type LayerId = keyof typeof ROLES;

const roleOf = (id: string): Role => ROLES[id as LayerId] ?? {};

const ids = Object.keys(ROLES) as LayerId[];

export const LAYER = Object.fromEntries(ids.map((id) => [id, id])) as {
	[K in LayerId]: K;
};

export const ABOVE_BUBBLES = ids.filter((id) => roleOf(id).aboveBubbles);

export const INTERACTIVE = ids.filter((id) => {
	const role = roleOf(id);
	return Boolean(role.hoverAs || role.band || role.point || role.clickable);
});

const HOVER_SHARED = new Set<string>([
	"branch-selected",
	"link-selected",
	"bus-selection",
]);

export const CLICKABLE = new Set<string>(
	ids.filter((id) => roleOf(id).clickable),
);

type Hit = {
	above: boolean;
	band: boolean;
	layer: string;
	properties: Record<string, unknown>;
	feature: MapGeoJSONFeature;
};

function topHit(hits: Hit[]) {
	return (
		hits.find(({ layer }) => roleOf(layer).point) ??
		hits.find(({ band }) => !band) ??
		hits[0]
	);
}

export function readHits(
	drawn: ReturnType<typeof drawZoom>,
	features: MapGeoJSONFeature[],
	staleBubbles = false,
) {
	const hits = features
		.map((feature) => {
			const role = roleOf(feature.layer.id);
			return {
				above:
					role.aboveBubbles === true &&
					(!HOVER_SHARED.has(feature.layer.id) ||
						feature.properties.selected === true),
				band: role.band === true,
				layer: role.hoverAs ?? feature.layer.id,
				properties: feature.properties,
				feature,
			};
		})
		.filter(
			(hit) =>
				(staleBubbles && hit.layer === "bubbles") ||
				holds(drawn, hit.layer, hit.properties),
		);
	const bubble = hits.find(({ layer }) => layer === "bubbles");
	return bubble
		? (topHit(hits.filter(({ above }) => above)) ?? bubble)
		: topHit(hits);
}

export function pickAt(
	ref: MapRef | null,
	drawn: ReturnType<typeof drawZoom>,
	point: PointLike,
):
	| { bubble: MapGeoJSONFeature }
	| { hit: NonNullable<ReturnType<typeof readHits>> }
	| { merged: true }
	| { stale: true }
	| null {
	if (ref === null) return null;
	const present = INTERACTIVE.filter((id) => ref.getLayer(id));
	// Not event.features: it can still hold the last feature hovered.
	const features =
		present.length === 0
			? []
			: ref.queryRenderedFeatures(point, { layers: present });
	const hit = readHits(drawn, features, true);
	if (hit === undefined)
		return features.some(
			({ properties }) => properties.drawing !== drawn.drawing,
		)
			? { stale: true }
			: null;
	if (hit.layer === "bubbles") return { bubble: hit.feature };
	if (hit.layer === "merged-hits") return { merged: true };
	return { hit };
}
