import { Layer, Source } from "@vis.gl/react-maplibre";
import { BUS_PX, GLYPH_PX } from "@/features/map/constants";
import type { drawNetwork } from "@/features/map/utils";

export type MapInk = {
	foreground: string;
	halo: string;
	bus: string;
};

const FONT = ["Noto Sans Bold"];

export function MapLayers({
	drawn,
	ink,
}: {
	drawn: ReturnType<typeof drawNetwork>;
	ink: MapInk;
}) {
	return (
		<Source id="buses" type="geojson" data={drawn.buses}>
			<Layer
				id="buses"
				type="symbol"
				layout={{
					"icon-image": `node|${ink.bus}|${ink.halo}`,
					"icon-size": BUS_PX / GLYPH_PX,
					"icon-allow-overlap": true,
					"icon-ignore-placement": true,
					"text-field": ["get", "name"],
					"text-font": FONT,
					"text-size": 11,
					"text-anchor": "top",
					"text-offset": [0, 0.9],
					"text-optional": true,
				}}
				paint={{
					"text-color": ink.foreground,
					"text-halo-color": ink.halo,
					"text-halo-width": 1.5,
				}}
			/>
		</Source>
	);
}
