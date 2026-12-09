import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Chart } from "@/components/chart/chart";
import { serializeChartSvg } from "@/components/chart/renderer-tanstack";
import {
	type ChartState,
	ChartStoreContext,
	createChartStore,
} from "@/components/chart/store";
import type { ChartProps } from "@/components/chart/types";

const WIDTH = 1200;
const PADDING = 24;
const FONT =
	'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const DRAW_TIMEOUT = 10_000;
const SVG_NS = "http://www.w3.org/2000/svg";

export interface ChartExportProps {
	chart: ChartProps;
	state: Pick<ChartState, "hidden" | "window" | "shareY">;
	subtitle: readonly string[];
	notes: readonly string[];
	onDrawn: (svg: string) => void;
	onError: (error: unknown) => void;
}

/**
 * Draws a light copy of the chart off screen, `WIDTH` wide with its title and subtitle,
 * and hands back one SVG of it: the plots, and the text and legend swatches marked
 * `data-export-text` and `data-export-swatch`.
 */
export function ChartExport({
	chart,
	state,
	subtitle,
	notes,
	onDrawn,
	onError,
}: ChartExportProps) {
	const [store] = useState(() => {
		const store = createChartStore();
		// Not the whole snapshot: its actions would act on the card's own store.
		const { hidden, window, shareY } = state;
		store.setState({ hidden, window, shareY });
		return store;
	});
	const frame = useRef<HTMLDivElement>(null);
	const done = useRef({ onDrawn, onError });
	useEffect(() => {
		const started = performance.now();
		let settled = false;
		let request = requestAnimationFrame(function check() {
			const node = frame.current;
			const panels = node
				? [...node.querySelectorAll("[data-slot=chart-panel]")]
				: [];
			const drawn =
				panels.length > 0 &&
				panels.every((panel) => panel.getAttribute("data-state") === "drawn");
			// One more frame once drawn, for a panel that redraws at its measured width.
			if (node && drawn && settled) {
				try {
					done.current.onDrawn(composeChartSvg(node));
				} catch (error) {
					done.current.onError(error);
				}
				return;
			}
			settled = drawn;
			if (!drawn && performance.now() - started > DRAW_TIMEOUT) {
				done.current.onError(new Error("The chart was not drawn in time."));
				return;
			}
			request = requestAnimationFrame(check);
		});
		return () => cancelAnimationFrame(request);
	}, []);
	return createPortal(
		<div
			ref={frame}
			inert
			// No scroll container here: a sticky pinned axis would stick to the viewport.
			className="light fixed top-0 flex flex-col gap-2 bg-card text-foreground [&_[data-slot=chart-pinned-axis]]:relative"
			style={{
				left: -2 * WIDTH,
				width: WIDTH,
				padding: PADDING,
				fontFamily: FONT,
			}}
		>
			<p data-export-text className="wrap-anywhere font-semibold text-base">
				{chart.title}
			</p>
			{subtitle.map((line) => (
				<p
					key={line}
					data-export-text
					className="wrap-anywhere text-muted-foreground text-xs"
				>
					{line}
				</p>
			))}
			<ChartStoreContext value={store}>
				<Chart {...chart} timeWindowControl={false} scrolls={false} exported />
			</ChartStoreContext>
			{notes.map((line) => (
				<p
					key={line}
					data-export-text
					className="wrap-anywhere text-muted-foreground text-xs"
				>
					{line}
				</p>
			))}
		</div>,
		document.body,
	);
}

/** Rasterises an SVG at twice its size. */
export async function chartPng(svg: string): Promise<Blob> {
	const url = URL.createObjectURL(
		new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
	);
	try {
		const image = new Image();
		image.src = url;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.naturalWidth * 2;
		canvas.height = image.naturalHeight * 2;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Canvas 2D is unavailable");
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
		return await new Promise((resolve, reject) =>
			canvas.toBlob((blob) =>
				blob ? resolve(blob) : reject(new Error("Canvas export failed")),
			),
		);
	} finally {
		URL.revokeObjectURL(url);
	}
}

const xml = (text: string) =>
	text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");

/** The lines the browser wrapped an element's text into, found from where each character sits. */
function linesOf(element: Element): string[] {
	const text = element.firstChild;
	if (element.childNodes.length !== 1 || !(text instanceof Text))
		return [element.textContent ?? ""];
	const range = document.createRange();
	const lines: string[] = [];
	let top = Number.NEGATIVE_INFINITY;
	let offset = 0;
	for (const character of text.data) {
		range.setStart(text, offset);
		offset += character.length;
		range.setEnd(text, offset);
		const at = range.getBoundingClientRect().top;
		if (at > top + 1) {
			lines.push("");
			top = at;
		}
		lines[lines.length - 1] += character;
	}
	return lines.length > 1 ? lines.map((line) => line.trim()) : [text.data];
}

function composeChartSvg(frame: HTMLElement): string {
	const origin = frame.getBoundingClientRect();
	const parts: string[] = [];
	let bottom = 0;
	for (const element of frame.querySelectorAll(
		"svg.ts-chart, .ts-chart-canvas, [data-export-text], [data-export-swatch]",
	)) {
		const box = element.getBoundingClientRect();
		const x = box.left - origin.left;
		const y = box.top - origin.top;
		bottom = Math.max(bottom, y + box.height);
		const style = getComputedStyle(element);
		if (element.matches("svg.ts-chart")) {
			parts.push(
				// The root declares the namespace and font once; the library repeats them.
				// Tags only, as a label may hold the same words.
				serializeChartSvg(element)
					.replaceAll(/<[^>]+>/g, (tag) =>
						tag
							.replace(` xmlns="${SVG_NS}"`, "")
							.replace(/ font-family="[^"]*"/, ""),
					)
					.replace("<svg", `<svg x="${x}" y="${y}"`)
					// A thinned label, drawn unseen to size its strip, is left out.
					.replaceAll(/<text[^>]* opacity="0"[^>]*>[^<]*<\/text>/g, ""),
			);
		} else if (element.matches(".ts-chart-canvas")) {
			const canvas = element.querySelector<HTMLCanvasElement>(
				".ts-chart-canvas__base",
			);
			const image = canvas?.toDataURL();
			// A canvas past the browser's size limit gives "data:,".
			if (!image || image === "data:,")
				throw new Error("A canvas plot could not be read.");
			parts.push(
				`<image x="${x}" y="${y}" width="${box.width}" height="${box.height}" href="${image}"/>`,
			);
		} else if (element.hasAttribute("data-export-swatch")) {
			parts.push(
				style.borderTopStyle === "dashed"
					? `<line x1="${x}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="${style.borderTopColor}" stroke-width="2" stroke-dasharray="3 2"/>`
					: `<rect x="${x + 1}" y="${y + 1}" width="${Math.max(0, box.width - 2)}" height="${Math.max(0, box.height - 2)}" rx="1" fill="${style.backgroundColor}" stroke="${style.borderTopColor}" stroke-width="2"/>`,
			);
		} else {
			const decoration = style.textDecorationLine.includes("line-through")
				? ' text-decoration="line-through"'
				: "";
			// Clipped to its box only when truncated, as on the card; another font may run wider.
			const overflow =
				element.scrollWidth > element.clientWidth ? "" : ' overflow="visible"';
			const lines = linesOf(element);
			const step = box.height / lines.length;
			const text =
				lines.length === 1
					? xml(lines[0] ?? "")
					: lines
							.map(
								(line, index) =>
									`<tspan x="0" y="${step * (index + 0.5)}" dy=".35em">${xml(line)}</tspan>`,
							)
							.join("");
			parts.push(
				`<svg x="${x}" y="${y}" width="${box.width}" height="${box.height}"${overflow}><text y="${box.height / 2}" dy=".35em" font-size="${style.fontSize}" font-weight="${style.fontWeight}" fill="${style.color}"${decoration}>${text}</text></svg>`,
			);
		}
	}
	const height = Math.ceil(bottom + PADDING);
	// A character XML cannot hold, such as a form feed in a name, breaks the file.
	return `<svg xmlns="${SVG_NS}" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" font-family="${xml(FONT)}"><rect width="100%" height="100%" fill="${getComputedStyle(frame).backgroundColor}"/>${parts.join("")}</svg>`.replaceAll(
		/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
		"\uFFFD",
	);
}
