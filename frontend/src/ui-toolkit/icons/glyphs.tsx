import { createLucideIcon, type LucideIcon } from "lucide-react";
import { forwardRef } from "react";

// The Figma glyphs are filled, and Lucide's `color` sets only `stroke`, so it is
// passed on as CSS `color` for the `currentColor` fill.
function glyph(name: string, d: string): LucideIcon {
	const Icon = createLucideIcon(name, [
		["path", { d, fill: "currentColor", stroke: "none" }],
	]);
	// biome-ignore lint/correctness/noComponentHookFactories: called once per glyph, at module level.
	const Glyph: LucideIcon = forwardRef(({ color, style, ...props }, ref) => (
		<Icon
			ref={ref}
			color={color}
			style={color === undefined ? style : { color, ...style }}
			{...props}
		/>
	));
	Glyph.displayName = Icon.displayName;
	return Glyph;
}

export const BusGlyph = glyph(
	"bus-glyph",
	"M12 1.6L21 6.8V17.2L12 22.4L3 17.2V6.8L12 1.6Z",
);

export const LineGlyph = glyph(
	"line-glyph",
	"M3 10H21C21.53 10 22.039 10.211 22.414 10.586C22.789 10.961 23 11.47 23 12C23 12.53 22.789 13.039 22.414 13.414C22.039 13.789 21.53 14 21 14H3C2.47 14 1.961 13.789 1.586 13.414C1.211 13.039 1 12.53 1 12C1 11.47 1.211 10.961 1.586 10.586C1.961 10.211 2.47 10 3 10Z",
);

export const LinkGlyph = glyph(
	"link-glyph",
	"M3 10H15V5.2L22.6 12L15 18.8V14H3C2.47 14 1.961 13.789 1.586 13.414C1.211 13.039 1 12.53 1 12C1 11.47 1.211 10.961 1.586 10.586C1.961 10.211 2.47 10 3 10Z",
);

export const TransformerGlyph = glyph(
	"transformer-glyph",
	"M8.4 4.8C9.667 4.811 10.909 5.156 12 5.8C13.093 5.154 14.338 4.809 15.608 4.8C16.878 4.791 18.127 5.118 19.23 5.747C20.333 6.377 21.25 7.287 21.887 8.385C22.525 9.483 22.861 10.73 22.861 12C22.861 13.27 22.525 14.517 21.887 15.615C21.25 16.713 20.333 17.623 19.23 18.253C18.127 18.882 16.878 19.209 15.608 19.2C14.338 19.191 13.093 18.846 12 18.2C11.044 18.764 9.971 19.1 8.864 19.181C7.757 19.261 6.646 19.085 5.619 18.666C4.591 18.246 3.675 17.595 2.94 16.763C2.206 15.93 1.674 14.94 1.386 13.868C1.098 12.796 1.062 11.672 1.28 10.584C1.499 9.496 1.966 8.473 2.645 7.595C3.324 6.717 4.196 6.008 5.195 5.523C6.193 5.038 7.29 4.791 8.4 4.8Z",
);

export const GeneratorGlyph = glyph(
	"generator-glyph",
	"M12 2L21.6 11.2V22H2.4V11.2L12 2Z",
);

export const LoadGlyph = glyph(
	"load-glyph",
	"M2.4 2H21.6V12.8L12 22L2.4 12.8V2Z",
);

// Wider than the viewBox, as in the Figma: the svg's own overflow clips its ends.
export const StorageUnitGlyph = glyph(
	"storage-unit-glyph",
	"M6.8 4.4H17.2C19.216 4.4 21.149 5.201 22.574 6.626C23.999 8.051 24.8 9.984 24.8 12C24.8 14.016 23.999 15.949 22.574 17.374C21.149 18.799 19.216 19.6 17.2 19.6H6.8C4.784 19.6 2.851 18.799 1.426 17.374C0.001 15.949 -0.8 14.016 -0.8 12C-0.8 9.984 0.001 8.051 1.426 6.626C2.851 5.201 4.784 4.4 6.8 4.4Z",
);

export const StoreGlyph = glyph(
	"store-glyph",
	"M8 1.6H16C17.379 1.6 18.702 2.148 19.677 3.123C20.652 4.098 21.2 5.421 21.2 6.8V17.2C21.2 18.579 20.652 19.902 19.677 20.877C18.702 21.852 17.379 22.4 16 22.4H8C6.621 22.4 5.298 21.852 4.323 20.877C3.348 19.902 2.8 18.579 2.8 17.2V6.8C2.8 5.421 3.348 4.098 4.323 3.123C5.298 2.148 6.621 1.6 8 1.6Z",
);
