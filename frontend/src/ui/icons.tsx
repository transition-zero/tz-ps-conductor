import { createLucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

export * from "lucide-react";

export const CustomGauge = createLucideIcon("custom-gauge", [
	["path", { d: "m12 14 4-4", className: "icon-needle", key: "needle" }],
	["path", { d: "M3.34 19a10 10 0 1 1 17.32 0", key: "dial" }],
]);

export const CustomMap = createLucideIcon("custom-map", [
	[
		"path",
		{
			d: "M3 6 L9 3 L15 6 L21 3 L21 18 L15 21 L9 18 L3 21 Z",
			className: "icon-sheet",
			key: "sheet",
		},
	],
	["path", { d: "M9 3 L9 18", className: "icon-fold-a", key: "fold-a" }],
	["path", { d: "M15 6 L15 21", className: "icon-fold-b", key: "fold-b" }],
]);

export const CustomTable = createLucideIcon("custom-table", [
	[
		"rect",
		{ x: "3", y: "3", width: "18", height: "18", rx: "2", key: "frame" },
	],
	["path", { d: "M9 3v18", className: "icon-col", key: "col" }],
	["path", { d: "M3 9h18", className: "icon-row", key: "row" }],
]);

export const CustomResults = createLucideIcon("custom-results", [
	["path", { d: "M3 3v16a2 2 0 0 0 2 2h16", key: "axes" }],
	["path", { d: "M8 17v-3", className: "icon-col-1", key: "col-1" }],
	["path", { d: "M13 17V5", className: "icon-col-2", key: "col-2" }],
	["path", { d: "M18 17V9", className: "icon-col-3", key: "col-3" }],
]);

export const CustomHome = createLucideIcon("custom-home", [
	[
		"rect",
		{
			x: "3",
			y: "3",
			width: "7",
			height: "7",
			rx: "1",
			className: "icon-tl",
			key: "tl",
		},
	],
	[
		"rect",
		{
			x: "14",
			y: "3",
			width: "7",
			height: "7",
			rx: "1",
			className: "icon-tr",
			key: "tr",
		},
	],
	[
		"rect",
		{
			x: "14",
			y: "14",
			width: "7",
			height: "7",
			rx: "1",
			className: "icon-br",
			key: "br",
		},
	],
	[
		"rect",
		{
			x: "3",
			y: "14",
			width: "7",
			height: "7",
			rx: "1",
			className: "icon-bl",
			key: "bl",
		},
	],
]);

export const CustomFolder = createLucideIcon("custom-folder", [
	[
		"path",
		{
			d: "M6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2",
			key: "folder",
		},
	],
]);

export const CustomNetwork = createLucideIcon("custom-network", [
	["circle", { cx: "12", cy: "5.5", r: "2.5", key: "top" }],
	["circle", { cx: "4.5", cy: "18.5", r: "2.5", key: "left" }],
	["circle", { cx: "19.5", cy: "18.5", r: "2.5", key: "right" }],
	[
		"path",
		{
			d: "M10.75 7.67 5.75 16.33",
			pathLength: 1,
			className: "icon-edge",
			key: "e1",
		},
	],
	[
		"path",
		{
			d: "M13.25 7.67l5 8.66",
			pathLength: 1,
			className: "icon-edge",
			key: "e2",
		},
	],
	[
		"path",
		{ d: "M7 18.5h10", pathLength: 1, className: "icon-edge", key: "e3" },
	],
]);

// Lucide's BookOpen; its pages take BookOpenText's lines on hover.
export const CustomBookOpen = createLucideIcon("custom-book-open", [
	["path", { d: "M12 5v16", key: "spine" }],
	[
		"path",
		{
			d: "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z",
			key: "pages",
		},
	],
	["path", { d: "M6 9h2", pathLength: 1, className: "icon-line", key: "l1" }],
	["path", { d: "M6 13h2", pathLength: 1, className: "icon-line", key: "l2" }],
	["path", { d: "M16 9h2", pathLength: 1, className: "icon-line", key: "l3" }],
	["path", { d: "M16 13h2", pathLength: 1, className: "icon-line", key: "l4" }],
]);

// Drawn on a 64 grid, too fine for Lucide's 24, so it is a plain SVG.
export function CustomBrokenBulb() {
	return (
		<svg
			className="custom-broken-bulb"
			viewBox="0 0 64 64"
			width="56"
			height="56"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden
		>
			<defs>
				<radialGradient id="icon-bulb-glow">
					<stop offset="0" stopColor="#f5c542" stopOpacity="0.55" />
					<stop offset="1" stopColor="#f5c542" stopOpacity="0" />
				</radialGradient>
			</defs>
			<path d="M24 40c0-5-6-8-6-16a14 14 0 0 1 18.5-13.3" />
			<path d="M41.5 14.5C44.4 17 46 20.3 46 24c0 8-6 11-6 16" />
			<path d="m36.5 10.7 1.2 3.1 2.2-1.4 1.6 2.1" />
			<path d="M28 40v-9l-2.5-3" />
			<path d="M36 40v-9l2.5-3.5" />
			<path d="M27 25.5l2.4 1.6M37.4 24.8l-2 1.4" />
			<path d="M24 44h16M25 48h14M27 52h10M30 56h4" />
			<path d="m47 58 3-2 1 2.5M53 59.5l2.5-.5" />
			<g className="icon-bulb-glow">
				<circle
					cx="32"
					cy="25"
					r="24"
					fill="url(#icon-bulb-glow)"
					stroke="none"
				/>
				<path d="M27 25.5l2.4 1.6M37.4 24.8l-2 1.4" stroke="#e0a800" />
			</g>
		</svg>
	);
}

// Lucide's Save, open at the lower right for a solid play mark.
export const CustomSavePlay = createLucideIcon("custom-save-play", [
	[
		"path",
		{
			d: "M21 12V8.8a2 2 0 0 0-.6-1.4l-3.8-3.8a2 2 0 0 0-1.4-.6H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7",
			key: "disk",
		},
	],
	["path", { d: "M7 3v4a1 1 0 0 0 1 1h7", key: "shutter" }],
	["path", { d: "M7 21v-7a1 1 0 0 1 1-1h4", key: "label" }],
	[
		"path",
		{
			d: "M15.5 15.2v6.6a.7.7 0 0 0 1.05.6l5.3-3.3a.7.7 0 0 0 0-1.2l-5.3-3.3a.7.7 0 0 0-1.05.6z",
			fill: "currentColor",
			key: "play",
		},
	],
]);

export function CustomAxisIcon(props: ComponentProps<"svg">) {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden {...props}>
			<path
				d="M4.6 3.9v7.9h8M11 10.2l1.7 1.6-1.7 1.6"
				stroke="currentColor"
				strokeWidth="0.64"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<path
				d="M9.54 4.32 8.43 6l-.16.03-1.6 2.22h1l1.16-1.73.18-.06 1.54-2.14zm-2.84 0 1.54 2.1.18-.01 1.25 1.84h.96L8.96 6.01l-.17.02-1.12-1.71z"
				fill="currentColor"
			/>
		</svg>
	);
}

export function CustomSwatchesIcon(props: ComponentProps<"svg">) {
	return (
		<svg viewBox="0 0 16 16" aria-hidden {...props}>
			<circle cx="5" cy="5" r="2.5" fill="var(--chart-4)" />
			<circle cx="11" cy="5" r="2.5" fill="var(--chart-7)" />
			<circle cx="5" cy="11" r="2.5" fill="var(--chart-6)" />
			<path d="M11 9v4M9 11h4" stroke="currentColor" strokeLinecap="round" />
		</svg>
	);
}
