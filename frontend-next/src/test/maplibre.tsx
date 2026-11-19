import type {
	LayerProps,
	MapProps,
	MapRef,
	SourceProps,
} from "@vis.gl/react-maplibre";
import { type ReactNode, type Ref, useImperativeHandle } from "react";
import { vi } from "vitest";

// Stands in for @vis.gl/react-maplibre, which needs WebGL. It records what the page
// asks the map to draw and lets a test fire the map's events.
function createDouble() {
	const instance = { setMissingStyleImageResolver: vi.fn(), addImage: vi.fn() };
	return {
		props: undefined as MapProps | undefined,
		mounts: 0,
		sources: new globalThis.Map<string, SourceProps>(),
		layers: new globalThis.Map<string, LayerProps>(),
		ref: {
			zoomIn: vi.fn(),
			zoomOut: vi.fn(),
			fitBounds: vi.fn(),
			getMap: () => instance,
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
	mapDouble.props = props;
	useImperativeHandle(ref, () => {
		mapDouble.mounts += 1;
		return mapDouble.ref as unknown as MapRef;
	}, []);
	return <div data-testid="map">{children}</div>;
}

export { MapDouble as Map };

export function Source({
	children,
	...props
}: SourceProps & { children?: ReactNode }) {
	mapDouble.sources.set(String(props.id), props);
	return <>{children}</>;
}

export function Layer(props: LayerProps) {
	mapDouble.layers.set(String(props.id), props);
	return null;
}
