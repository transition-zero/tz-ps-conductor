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

// TransitionZero's technology colours, from the most specific row that names each
// technology; the palest and darkest are darkened or lightened to 1.5:1 against the
// white card and the dark background.
const RECOGNISED: ReadonlyMap<string, string> = new Map([
	["solar", "#fdcc5b"],
	["solar pv", "#fdcc5b"],
	["solar utility", "#edcf8a"],
	["utility solar", "#edcf8a"],
	["solar rooftop", "#e0d1af"],
	["rooftop solar", "#e0d1af"],
	["wind", "#06a299"],
	["onwind", "#93e0d9"],
	["onshore wind", "#93e0d9"],
	["offwind", "#66dad0"],
	["offwind ac", "#66dad0"],
	["offwind dc", "#66dad0"],
	["offshore wind", "#66dad0"],
	["hydro", "#8292e8"],
	["ror", "#8292e8"],
	["run of river", "#8292e8"],
	["tidal", "#25367b"],
	["marine", "#2e4ad9"],
	["biomass", "#e25329"],
	["geothermal", "#f75726"],
	["coal", "#363338"],
	["hard coal", "#363338"],
	["lignite", "#363338"],
	["subcritical", "#3a3538"],
	["supercritical", "#4f4444"],
	["ultrasupercritical", "#5d4e4c"],
	["igcc", "#6b5853"],
	["gas", "#bababa"],
	["natural gas", "#bababa"],
	["ccgt", "#999999"],
	["ocgt", "#777777"],
	["oil", "#5d407c"],
	["nuclear", "#ee9dda"],
	["coal ccs", "#b18873"],
	["gas ccs", "#c6c6c6"],
	["beccs", "#fa9474"],
	["ammonia", "#d9a88b"],
	["hydrogen", "#d2d2d2"],
	["h2", "#d2d2d2"],
	["storage", "#69b2f5"],
	["battery", "#b9d6f1"],
	["batteries", "#b9d6f1"],
	["phs", "#a5d1f9"],
	["pumped hydro", "#a5d1f9"],
	["interconnector", "#ba63da"],
	["interconnectors", "#ba63da"],
	["dsr", "#feba9a"],
	["demand response", "#feba9a"],
	["ac", "#ffb405"],
	["electricity", "#ffb405"],
	["co2", "#bababa"],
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
