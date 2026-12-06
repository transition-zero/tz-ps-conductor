// 64 colours a golden angle (137.5°) of OKLCH hue apart from 30°, each a step through four
// lightness and chroma tiers, so neighbours differ in both and none repeats until the
// end. Each is fitted to sRGB and reads on a light and a dark background.
export const COLOUR_SEQUENCE: readonly string[] = [
	"#ea6c5a",
	"#128967",
	"#c9a3f5",
	"#755504",
	"#18a9cb",
	"#b64775",
	"#96c979",
	"#45549d",
	"#e4762b",
	"#0e867e",
	"#de9ce2",
	"#655c09",
	"#06a2ed",
	"#bc4753",
	"#73ce96",
	"#5e4b97",
	"#d0860b",
	"#078491",
	"#ee97c9",
	"#50640b",
	"#5b96fa",
	"#bb4d2b",
	"#51d0b3",
	"#72448a",
	"#b89313",
	"#1180a4",
	"#f896ad",
	"#2b6b28",
	"#878af8",
	"#ab5d0d",
	"#3bcfcf",
	"#813e78",
	"#9e9f11",
	"#0f79c4",
	"#fb9890",
	"#066c4a",
	"#a97eeb",
	"#996a06",
	"#44cae7",
	"#8b3a61",
	"#76ab31",
	"#4f6dcc",
	"#f79e75",
	"#0e695f",
	"#c374d4",
	"#877402",
	"#61c3f9",
	"#913947",
	"#39b361",
	"#7262c6",
	"#eca760",
	"#00686f",
	"#d76cb6",
	"#6e7e01",
	"#87bafd",
	"#923c2b",
	"#17b28d",
	"#8d58b7",
	"#dab155",
	"#09657d",
	"#e56893",
	"#428824",
	"#a3b2fe",
	"#8b4509",
];

const RECOGNISED: ReadonlyMap<string, string> = new Map([
	["solar", "#f5c518"],
	["solar pv", "#f5c518"],
	["wind", "#2a9d8f"],
	["onwind", "#2a9d8f"],
	["onshore wind", "#2a9d8f"],
	["offwind", "#1d6fa5"],
	["offshore wind", "#1d6fa5"],
	["gas", "#e07b39"],
	["natural gas", "#e07b39"],
	["ocgt", "#e07b39"],
	["ccgt", "#c4622d"],
	["coal", "#3d3d3d"],
	["hard coal", "#3d3d3d"],
	["lignite", "#6b4e31"],
	["nuclear", "#8e44ad"],
	["hydro", "#2e86de"],
	["ror", "#5dade2"],
	["run of river", "#5dade2"],
	["oil", "#7a4f2b"],
	["biomass", "#5a9e3a"],
	["geothermal", "#b3412f"],
	["battery", "#d63384"],
	["hydrogen", "#9b59b6"],
	["h2", "#9b59b6"],
]);

/**
 * The colour a new component named `name` takes: its conventional colour where the
 * name is recognised, else the first of the sequence `inUse` lacks, else one the
 * name picks once every colour is taken.
 */
export function colourFor(name: string, inUse: ReadonlySet<string>): string {
	const recognised = RECOGNISED.get(
		name.trim().toLowerCase().replace(/[-_]/g, " "),
	);
	if (recognised !== undefined) return recognised;
	const free = COLOUR_SEQUENCE.find((colour) => !inUse.has(colour));
	if (free !== undefined) return free;
	// Every colour is taken: the name picks one, so a batch spreads over them.
	let hash = 0;
	for (const unit of name.trim())
		hash = (hash * 31 + (unit.codePointAt(0) ?? 0)) >>> 0;
	return COLOUR_SEQUENCE[hash % COLOUR_SEQUENCE.length] ?? "";
}
