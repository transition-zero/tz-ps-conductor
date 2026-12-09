import { GENERIC_GLYPH, GLYPHS } from "@/features/networks/constants";
import { cn } from "@/lib/utils";

export function ComponentGlyph({
	glyph,
	className,
}: {
	glyph: string;
	className?: string;
}) {
	return (
		<svg
			aria-hidden
			viewBox="0 0 12 12"
			className={cn("size-3.5 shrink-0", className)}
		>
			{(GLYPHS.get(glyph) ?? GENERIC_GLYPH).map(({ d, paint, stroke }) => (
				<path
					key={d}
					d={d}
					className={paint}
					strokeWidth={stroke}
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			))}
		</svg>
	);
}
