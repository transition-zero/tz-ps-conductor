import { GLYPHS } from "@/features/networks/constants";
import { cn } from "@/lib/utils";

export function StoreGlyph({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden
			viewBox="0 0 12 12"
			className={cn("size-3.5 shrink-0", className)}
		>
			<path
				d={GLYPHS.get("storage_unit")?.[0]?.d}
				fill="none"
				strokeWidth="1.3"
				className="stroke-type-store"
			/>
		</svg>
	);
}
