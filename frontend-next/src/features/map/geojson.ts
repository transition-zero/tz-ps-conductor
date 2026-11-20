export type Position = [number, number];
export type Feature<G, P> = { type: "Feature"; geometry: G; properties: P };
export type Collection<G, P> = {
	type: "FeatureCollection";
	features: Feature<G, P>[];
};
export type Point = { type: "Point"; coordinates: Position };
export type MultiLineString = {
	type: "MultiLineString";
	coordinates: Position[][];
};
export type LineString = { type: "LineString"; coordinates: Position[] };

export function collection<G, P>(features: Feature<G, P>[]): Collection<G, P> {
	return { type: "FeatureCollection", features };
}

export function feature<G, P>(geometry: G, properties: P): Feature<G, P> {
	return { type: "Feature", geometry, properties };
}
