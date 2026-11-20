import { isDeepStrictEqual } from "node:util";
import { act } from "@testing-library/react";
import type {
	AttributionControlProps,
	LayerProps,
	MapProps,
	MapRef,
	SourceProps,
} from "@vis.gl/react-maplibre";
import {
	createContext,
	type ReactNode,
	type Ref,
	useContext,
	useImperativeHandle,
	useState,
} from "react";
import { vi } from "vitest";

// Stands in for @vis.gl/react-maplibre, which needs WebGL. It records what the page
// asks the map to draw and lets a test fire the map's events.
function drawing() {
	return {
		sources: new globalThis.Map<string, SourceProps>(),
		layers: new globalThis.Map<string, LayerProps>(),
	};
}

// What the mounted map draws, so a remounted map's layers never mix with its predecessor's.
const Drawing = createContext(drawing());

function createDouble() {
	// The zoom MapLibre reports, as fitted when the map is built.
	const camera = { zoom: 0 };
	const instance = {
		getZoom: () => camera.zoom,
		setMissingStyleImageResolver: vi.fn(),
		getContainer: () =>
			document.querySelector<HTMLElement>('[data-testid="map"]') ??
			document.createElement("div"),
		addImage: vi.fn(),
		keyboard: { disableRotation: vi.fn() },
		touchZoomRotate: { disableRotation: vi.fn() },
	};
	return {
		props: undefined as MapProps | undefined,
		attribution: undefined as AttributionControlProps | undefined,
		idleOnRedraw: false,
		// The props the mounted map was built with, as MapLibre reads initialViewState.
		built: undefined as MapProps | undefined,
		mounts: 0,
		camera,
		...drawing(),
		ref: {
			zoomIn: vi.fn(),
			zoomOut: vi.fn(),
			fitBounds: vi.fn(),
			easeTo: vi.fn(),
			getZoom: () => camera.zoom,
			getLayer: (id: string) => mapDouble.layers.get(id),
			// What MapLibre has drawn under a point, which a test sets.
			queryRenderedFeatures: vi.fn(
				(_point: unknown, _options: unknown): unknown[] => [],
			),
			getMap: () => instance,
			getContainer: () => instance.getContainer(),
		},
		instance,
	};
}

export let mapDouble = createDouble();

export function resetMapDouble() {
	mapDouble = createDouble();
}

type Callbacks = {
	[K in keyof MapProps as K extends `on${string}` ? K : never]-?: MapProps[K];
};

export function fireMapEvent<K extends keyof Callbacks>(
	name: K,
	event: Parameters<NonNullable<Callbacks[K]>>[0] | Record<string, unknown>,
) {
	const handler = mapDouble.props?.[name] as
		| ((event: unknown) => void)
		| undefined;
	handler?.(event);
}

function MapDouble({
	ref,
	children,
	...props
}: MapProps & { ref?: Ref<MapRef>; children?: ReactNode }) {
	const [own] = useState(drawing);
	const [built] = useState(props);
	mapDouble.props = props;
	mapDouble.built = built;
	mapDouble.sources = own.sources;
	mapDouble.layers = own.layers;
	useImperativeHandle(ref, () => {
		mapDouble.mounts += 1;
		return mapDouble.ref as unknown as MapRef;
	}, []);
	return (
		<Drawing value={own}>
			<div data-testid="map">{children}</div>
		</Drawing>
	);
}

export { MapDouble as Map };

export function Source({
	children,
	...props
}: SourceProps & { children?: ReactNode }) {
	const { sources } = useContext(Drawing);
	const was = sources.get(String(props.id));
	sources.set(String(props.id), props);
	if (
		mapDouble.idleOnRedraw &&
		was !== undefined &&
		!isDeepStrictEqual(
			(was as { data?: unknown }).data,
			(props as { data?: unknown }).data,
		)
	)
		setTimeout(() => act(() => mapDouble.props?.onIdle?.({} as never)));
	return <>{children}</>;
}

export function Layer(props: LayerProps) {
	useContext(Drawing).layers.set(String(props.id), props);
	return null;
}

export function AttributionControl(props: AttributionControlProps) {
	mapDouble.attribution = props;
	return (
		<div className="maplibregl-control-container">
			<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>
		</div>
	);
}
