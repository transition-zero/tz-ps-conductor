import { GENERIC_GLYPH, GLYPHS } from "@/features/networks/constants";
import { cn } from "@/lib/utils";

export function ComponentGlyph({
	glyph,
	className,
}: {
	glyph: string;
	className?: string;
}) {
	const { d, fill } = GLYPHS.get(glyph) ?? GENERIC_GLYPH;
	return (
		<svg
			aria-hidden
			viewBox="0 0 12 12"
			className={cn("size-3.5 shrink-0", fill, className)}
		>
			<path d={d} />
		</svg>
	);
}
