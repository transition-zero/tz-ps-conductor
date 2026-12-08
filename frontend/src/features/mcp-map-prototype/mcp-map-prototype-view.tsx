// PROTOTYPE, delete me. It answers one question: can an MCP Apps view in Claude Code draw
// the Map tab's map? It draws the Network card's map (MapCanvas and useMapDrawing), runs
// each probe on its own, shows what it measured, and sends the same to the server.
import { useLingui } from "@lingui/react/macro";
import { App } from "@modelcontextprotocol/ext-apps";
import type { ComponentColumns } from "@tz-ps-conductor/sdk/generated/model";
import type { MapRef } from "@vis.gl/react-maplibre";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BASEMAP_STYLE, FIT_MAX_ZOOM } from "@/features/map/constants";
import { MapCanvas } from "@/features/map/map-canvas";
import {
	buildMapData,
	type MapData,
	mapColumnsParams,
} from "@/features/map/map-reads";
import { drawNetwork } from "@/features/map/network";
import { useMapDrawing } from "@/features/map/use-map-drawing";
import { fitPadding } from "@/features/map/utils";

type Facts = Record<string, unknown>;

const TILE = "https://tiles.openfreemap.org/natural_earth/ne2sr/0/0/0.png";
const NO_KINDS_HIDDEN = new Set<never>();
const COLUMNS_META_KEY = "tz-ps-conductor/map-columns";

const violations: { directive: string; blocked: string }[] = [];
document.addEventListener("securitypolicyviolation", (event) => {
	violations.push({
		directive: event.violatedDirective,
		blocked: event.blockedURI.slice(0, 120),
	});
});

const FIXED: MapData = {
	version_id: "prototype",
	buses: {
		name: ["London", "Birmingham", "Manchester", "Edinburgh", "Cardiff"],
		x: [-0.13, -1.9, -2.24, -3.19, -3.18],
		y: [51.51, 52.48, 53.48, 55.95, 51.48],
		carrier: ["AC", "AC", "AC", "AC", "AC"],
		v_nom: [400, 400, 400, 400, 400],
	},
	lines: {
		name: ["L1", "L2", "L3", "L4"],
		bus0: ["London", "Birmingham", "Manchester", "London"],
		bus1: ["Birmingham", "Manchester", "Edinburgh", "Cardiff"],
		s_nom: [4000, 3000, 2000, 1500],
		length: [160, 115, 280, 210],
	},
	transformers: { name: [], bus0: [], bus1: [], s_nom: [] },
	links: {
		name: ["Western link"],
		bus0: ["Edinburgh"],
		bus1: ["Cardiff"],
		carrier: ["DC"],
		p_nom: [2200],
		ports: {},
	},
	generators: {
		name: ["Wind north", "Gas south", "Solar west", "Nuclear mid"],
		bus: ["Edinburgh", "London", "Cardiff", "Birmingham"],
		carrier: ["wind", "gas", "solar", "nuclear"],
		p_nom: [6000, 8000, 1500, 3200],
	},
	loads: {
		name: ["Load London", "Load Manchester"],
		bus: ["London", "Manchester"],
		p_set: [9000, 4000],
	},
	storage_units: {
		name: ["Battery"],
		bus: ["Manchester"],
		carrier: ["battery"],
		p_nom: [500],
	},
	stores: { name: [], bus: [], carrier: [], e_nom: [] },
	carriers: {
		name: ["wind", "gas", "solar", "nuclear", "battery", "AC", "DC"],
		color: ["#3b82f6", "#ef4444", "#f59e0b", "#8b5cf6", "#10b981", null, null],
		nice_name: ["Wind", "Gas", "Solar", "Nuclear", "Battery", null, null],
	},
};

function tryWorker(url: string, type?: "module"): Promise<string> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve("timeout"), 4000);
		const settle = (answer: string) => {
			clearTimeout(timer);
			resolve(answer);
		};
		try {
			const worker = new Worker(url, type ? { type } : undefined);
			worker.onmessage = (event) => {
				worker.terminate();
				settle(String(event.data));
			};
			worker.onerror = (event) =>
				settle(`error: ${event.message || "blocked"}`);
		} catch (error) {
			settle(`threw: ${String(error)}`);
		}
	});
}

const blobOf = (source: string) =>
	URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
const dataOf = (source: string) =>
	`data:text/javascript;base64,${btoa(source)}`;

async function tryFetch(url: string): Promise<string> {
	try {
		// biome-ignore lint/style/noRestrictedGlobals: the prototype probes whether the view's sandbox allows a request.
		const response = await fetch(url);
		return `status ${response.status}`;
	} catch (error) {
		return `threw: ${String(error)}`;
	}
}

function tryWebGL2(): Facts {
	const gl = document.createElement("canvas").getContext("webgl2");
	if (gl === null) return { webgl2: false };
	const info = gl.getExtension("WEBGL_debug_renderer_info");
	return {
		webgl2: true,
		webgl_renderer: info
			? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
			: "hidden",
	};
}

async function runProbes(): Promise<Facts> {
	const echo = "postMessage('ok')";
	const fetching = `fetch(${JSON.stringify(TILE)}).then((r) => postMessage('status ' + r.status)).catch((e) => postMessage('threw: ' + e))`;
	const [blobClassic, blobModule, dataClassic, dataModule, workerFetch] =
		await Promise.all([
			tryWorker(blobOf(echo)),
			tryWorker(blobOf(echo), "module"),
			tryWorker(dataOf(echo)),
			tryWorker(dataOf(echo), "module"),
			tryWorker(blobOf(fetching)),
		]);
	return {
		...tryWebGL2(),
		worker_blob_classic: blobClassic,
		worker_blob_module: blobModule,
		worker_data_classic: dataClassic,
		worker_data_module: dataModule,
		worker_blob_fetch_tile: workerFetch,
		page_fetch_style: await tryFetch(BASEMAP_STYLE.light),
		page_fetch_tile: await tryFetch(TILE),
		csp_meta:
			document
				.querySelector('meta[http-equiv="Content-Security-Policy"]')
				?.getAttribute("content") ?? null,
		user_agent: navigator.userAgent,
		origin: location.origin,
	};
}

function applyTheme(theme: string | undefined) {
	const dark =
		theme === "dark" ||
		(theme === undefined && matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.classList.toggle("dark", dark);
	document.documentElement.classList.toggle("light", !dark);
}

function PrototypeMap({
	data,
	note,
}: {
	data: MapData;
	note: (facts: Facts) => void;
}) {
	const { i18n } = useLingui();
	const map = useRef<MapRef | null>(null);
	const pane = useRef<HTMLDivElement | null>(null);
	const loaded = useRef(false);
	const errors = useRef<string[]>([]);
	const [zoom, setZoom] = useState(0);
	const [basemapFailed, setBasemapFailed] = useState(false);
	const network = useMemo(
		() =>
			drawNetwork(data, {
				count: (count) => i18n.number(count),
				buses: (count) => `${i18n.number(count)} buses`,
			}),
		[data, i18n],
	);
	const { drawn } = useMapDrawing({
		network,
		zoom,
		hidden: NO_KINDS_HIDDEN,
		selection: null,
		filterFade: null,
		tabType: null,
	});
	const measure = (stage: string) => {
		const instance = map.current?.getMap();
		if (!instance) return;
		const features = instance.queryRenderedFeatures();
		const bySource: Record<string, number> = {};
		for (const feature of features)
			bySource[feature.source] = (bySource[feature.source] ?? 0) + 1;
		note({
			[`map_${stage}`]: true,
			map_style_layers: instance.getStyle().layers.length,
			map_tiles_loaded: instance.areTilesLoaded(),
			map_rendered_by_source: bySource,
			map_basemap_failed: basemapFailed,
			map_zoom: instance.getZoom(),
		});
	};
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
					measure("loaded");
				}}
				onIdle={() => measure("idle")}
				onError={(event) => {
					errors.current.push(
						`${event.error?.name}: ${event.error?.message}`.slice(0, 200),
					);
					note({ map_errors: [...errors.current] });
					if (event.error?.name === "GPUInitializationError")
						note({ map_no_webgl: true });
					else if (!loaded.current) setBasemapFailed(true);
				}}
				attribution="bottom-right"
			/>
		</div>
	);
}

export function McpMapPrototypeView() {
	const app = useRef<App | null>(null);
	const [data, setData] = useState<MapData | null>(null);
	const [facts, setFacts] = useState<Facts>({});
	const note = useCallback(
		(more: Facts) => setFacts((held) => ({ ...held, ...more })),
		[],
	);

	useEffect(() => {
		const held = new App({ name: "Conductor map prototype", version: "0.0.0" });
		app.current = held;
		held.ontoolresult = (result) => {
			const asked = result.structuredContent as
				| { project?: string | null; name?: string | null; version_id?: string }
				| undefined;
			if (!asked?.project || !asked.name) {
				note({ data: "fixed network" });
				setData(FIXED);
				return;
			}
			const label = `${asked.project} / ${asked.name}`;
			const carried = result._meta?.[COLUMNS_META_KEY] as
				| ComponentColumns
				| undefined;
			if (carried !== undefined) {
				note({
					data: `${label}, from the answer's _meta`,
					meta_columns: "ok",
					meta_columns_bytes: JSON.stringify(carried).length,
				});
				setData(buildMapData(carried));
			} else note({ meta_columns: "absent" });
			const started = performance.now();
			const { version: _, ...params } = mapColumnsParams(undefined) as Facts;
			held
				.callServerTool({
					name: "read_map_columns_prototype",
					arguments: {
						project: asked.project,
						network: asked.name,
						...params,
						...(asked.version_id ? { version_id: asked.version_id } : {}),
					},
				})
				.then((answer) => {
					if (answer.isError) throw new Error(JSON.stringify(answer.content));
					const body = answer.structuredContent as unknown as ComponentColumns;
					note({
						tool_call_columns: `ok in ${Math.round(performance.now() - started)} ms`,
					});
					if (carried === undefined) {
						note({ data: `${label}, from the view's tool call` });
						setData(buildMapData(body));
					}
				})
				.catch((error: unknown) => {
					note({ tool_call_columns: `failed: ${String(error).slice(0, 300)}` });
					if (carried === undefined) {
						note({ data: "fixed network, because no real data arrived" });
						setData(FIXED);
					}
				});
		};
		const followTheme = () => {
			const theme = held.getHostContext()?.theme;
			applyTheme(theme);
			note({
				theme_host: theme ?? "not sent",
				theme_system: matchMedia("(prefers-color-scheme: dark)").matches
					? "dark"
					: "light",
				theme_page: document.documentElement.classList.contains("dark")
					? "dark"
					: "light",
			});
		};
		held.onhostcontextchanged = followTheme;
		held
			.connect()
			.then(() => {
				followTheme();
				note({
					connected: true,
					host: held.getHostVersion(),
					host_capabilities: held.getHostCapabilities(),
					host_context: held.getHostContext(),
				});
			})
			.catch((error: unknown) => note({ connect_error: String(error) }));
		void runProbes().then(note);
		// Opened as a plain page, with no client: draw the fixed network at once.
		if (window.parent === window) {
			note({ data: "fixed, no host" });
			setData(FIXED);
		}
		return () => {
			void held.close();
		};
	}, [note]);

	useEffect(() => {
		if (!facts.connected) return;
		const timer = setTimeout(() => {
			void app.current
				?.callServerTool({
					name: "report_map_probe",
					arguments: { report: { ...facts, csp_violations: violations } },
				})
				.catch((error: unknown) => {
					if (!facts.report_error) note({ report_error: String(error) });
				});
			// A second way back, for a client that lets a view call no server tool.
			const { host_context: _held, ...brief } = facts;
			void app.current
				?.updateModelContext({
					content: [
						{
							type: "text",
							text: `Conductor map prototype measured: ${JSON.stringify({ ...brief, csp_violations: violations })}`,
						},
					],
				})
				.catch(() => undefined);
		}, 1500);
		return () => clearTimeout(timer);
	}, [facts, note]);

	return (
		<section className="flex min-w-0 flex-col gap-2 bg-background p-4 text-foreground">
			<h1 className="font-medium text-sm">{"PROTOTYPE: Conductor map"}</h1>
			{data === null ? (
				<p className="text-muted-foreground text-sm">
					{"Waiting for the map's data"}
				</p>
			) : (
				<PrototypeMap data={data} note={note} />
			)}
		</section>
	);
}
