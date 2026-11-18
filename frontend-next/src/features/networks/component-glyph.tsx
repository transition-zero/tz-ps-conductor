import { cn } from "@/lib/utils";

const GLYPHS: Record<string, { d: string; fill: string }> = {
	buses: {
		d: "M6 .8 10.5 3.4v5.2L6 11.2 1.5 8.6V3.4z",
		fill: "fill-type-bus",
	},
	lines: {
		d: "M1.5 5h9a1 1 0 0 1 0 2h-9a1 1 0 0 1 0-2z",
		fill: "fill-type-line",
	},
	links: {
		d: "M1.5 5h6V2.6L11.3 6 7.5 9.4V7h-6a1 1 0 0 1 0-2z",
		fill: "fill-type-link",
	},
	transformers: {
		d: "M4.2 2.4a3.6 3.6 0 0 1 1.8.5 3.6 3.6 0 1 1 0 6.2 3.6 3.6 0 1 1-1.8-6.7z",
		fill: "fill-type-transformer",
	},
	generators: {
		d: "M6 1 10.8 5.6V11H1.2V5.6z",
		fill: "fill-type-generator",
	},
	loads: { d: "M1.2 1h9.6v5.4L6 11 1.2 6.4z", fill: "fill-type-load" },
	storage_units: {
		d: "M3.4 2.2h5.2a3.8 3.8 0 0 1 0 7.6H3.4a3.8 3.8 0 0 1 0-7.6z",
		fill: "fill-type-storage-unit",
	},
	stores: {
		d: "M4 .8h4a2.6 2.6 0 0 1 2.6 2.6v5.2A2.6 2.6 0 0 1 8 11.2H4a2.6 2.6 0 0 1-2.6-2.6V3.4A2.6 2.6 0 0 1 4 .8z",
		fill: "fill-type-store",
	},
};

export function ComponentGlyph({
	token,
	className,
}: {
	token: string;
	className?: string;
}) {
	const glyph = GLYPHS[token];
	if (glyph === undefined) return null;
	return (
		<svg
			aria-hidden
			viewBox="0 0 12 12"
			className={cn("size-3.5 shrink-0", glyph.fill, className)}
		>
			<path d={glyph.d} />
		</svg>
	);
}
