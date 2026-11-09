import { createLucideIcon } from "lucide-react";

export * from "lucide-react";

// The animated parts carry `className`: lucide passes a node's attributes to React as
// they are, so `class` would reach the DOM as an unknown prop. Their keyframes are in
// src/styles.css, keyed on these names and the `lucide-custom-*` class of each icon.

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
