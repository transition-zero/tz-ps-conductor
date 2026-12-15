import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { App } from "@modelcontextprotocol/ext-apps";
import type { ComponentColumns } from "@tz-ps-conductor/sdk/generated/model";
import type { MapRef } from "@vis.gl/react-maplibre";
import { useEffect, useMemo, useRef, useState } from "react";
import { FIT_MAX_ZOOM, type MapKind } from "@/features/map/constants";
import { MapCanvas } from "@/features/map/map-canvas";
import { buildMapData, type MapData } from "@/features/map/map-reads";
import {
	drawNetwork,
	hasCoordinates,
	type Network,
} from "@/features/map/network";
import { useMapDrawing } from "@/features/map/use-map-drawing";
import { fitPadding } from "@/features/map/utils";

/** What the show_map tool answers as its structured content. */
export interface McpMapSummary {
	project: string;
	name: string;
	version_id: string;
}

/** Where the tool's answer holds the columns: MAP_COLUMNS_META_KEY of the server's map_tools.py. */
export const MAP_COLUMNS_META_KEY = "tz-ps-conductor/map-columns";

const isMapSummary = (content: unknown): content is McpMapSummary =>
	typeof content === "object" &&
	content !== null &&
	"project" in content &&
	"name" in content;

const isColumns = (held: unknown): held is ComponentColumns =>
	typeof held === "object" && held !== null && "types" in held;

// A marker, not a message: the effect that sets it runs once, outside any render.
const NO_DATA = "no-data";

const NO_KINDS_HIDDEN = new Set<MapKind>();

function applyTheme(theme: string | undefined) {
	const dark =
		theme === "dark" ||
		(theme === undefined && matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.classList.toggle("dark", dark);
	document.documentElement.classList.toggle("light", !dark);
}

function McpMapCanvas({
	network,
	onNoWebGL,
}: {
	network: Network;
	onNoWebGL: () => void;
}) {
	const map = useRef<MapRef | null>(null);
	const pane = useRef<HTMLDivElement | null>(null);
	const loaded = useRef(false);
	const [zoom, setZoom] = useState(0);
	const [basemapFailed, setBasemapFailed] = useState(false);
	const { drawn } = useMapDrawing({
		network,
		zoom,
		hidden: NO_KINDS_HIDDEN,
		selection: null,
		filterFade: null,
		tabType: null,
	});
	return (
		<div ref={pane} className="relative isolate h-105">
			<MapCanvas
				map={map}
				basemap={{ attempt: 0, failed: basemapFailed }}
				bounds={network.bounds ?? undefined}
				fitOptions={() => ({
					padding: fitPadding(
						pane.current?.clientWidth ?? 0,
						pane.current?.clientHeight ?? 0,
					),
					maxZoom: FIT_MAX_ZOOM,
				})}
				drawn={drawn}
				live={null}
				onZoom={setZoom}
				onLoad={() => {
					loaded.current = true;
				}}
				onError={(event) => {
					if (event.error?.name === "GPUInitializationError") onNoWebGL();
					else if (!loaded.current) setBasemapFailed(true);
				}}
				attribution="bottom-right"
			/>
		</div>
	);
}

export function McpMapView() {
	const { t, i18n } = useLingui();
	const [answer, setAnswer] = useState<{
		summary: McpMapSummary;
		data: MapData;
	} | null>(null);
	const [failure, setFailure] = useState<string | null>(null);
	const [noWebGL, setNoWebGL] = useState(false);

	useEffect(() => {
		const app = new App({ name: "Conductor map", version: "0.0.0" });
		app.ontoolresult = (result) => {
			const columns = result._meta?.[MAP_COLUMNS_META_KEY];
			if (isMapSummary(result.structuredContent) && isColumns(columns)) {
				setFailure(null);
				setAnswer({
					summary: result.structuredContent,
					data: buildMapData(columns),
				});
			} else setFailure(NO_DATA);
		};
		// The callback takes only the fields that changed, so a change of another field
		// holds no theme. The app merges each change before the callback runs.
		const followTheme = () => applyTheme(app.getHostContext()?.theme);
		app.onhostcontextchanged = followTheme;
		// A host that sends no theme leaves the choice to the system's own setting.
		const system = matchMedia("(prefers-color-scheme: dark)");
		system.addEventListener("change", followTheme);
		app
			.connect()
			.then(followTheme)
			.catch((error: unknown) => setFailure(String(error)));
		return () => {
			system.removeEventListener("change", followTheme);
			void app.close();
		};
	}, []);

	const network = useMemo(
		() =>
			answer === null
				? null
				: drawNetwork(answer.data, {
						count: (count) => i18n.number(count),
						buses: (count) =>
							t`${plural(count, { one: "# bus", other: "# buses" })}`,
					}),
		[answer, i18n, t],
	);

	if (failure !== null)
		return (
			<p className="p-4 text-destructive text-sm">
				{failure === NO_DATA ? t`The tool answered no map data.` : failure}
			</p>
		);
	if (answer === null || network === null)
		return (
			<p className="p-4 text-muted-foreground text-sm">{t`Waiting for the map's data`}</p>
		);
	const unplotted = network.hidden;
	let body = (
		<McpMapCanvas network={network} onNoWebGL={() => setNoWebGL(true)} />
	);
	if (noWebGL)
		body = (
			<p className="text-muted-foreground text-sm">{t`This device can't draw the map`}</p>
		);
	else if (network.bounds === null)
		body = (
			<p className="text-muted-foreground text-sm">
				{hasCoordinates(answer.data)
					? t`This network's coordinates are not longitude and latitude`
					: t`This network's buses have no coordinates`}
			</p>
		);
	return (
		<section className="flex min-w-0 flex-col gap-2 bg-background p-4 text-foreground">
			<header className="flex min-w-0 flex-col">
				<h1 className="truncate font-medium text-sm">{t`Map`}</h1>
				<p className="truncate text-muted-foreground text-xs">
					{answer.summary.project} / {answer.summary.name}
				</p>
			</header>
			{body}
			{unplotted > 0 && network.bounds !== null && (
				<p className="text-muted-foreground text-xs">
					{t`${plural(unplotted, {
						one: "# bus not shown",
						other: "# buses not shown",
					})}`}
				</p>
			)}
		</section>
	);
}
