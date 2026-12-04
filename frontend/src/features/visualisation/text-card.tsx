import type { ReactNode } from "react";
import type { TextCard as TextCardContent } from "@/features/visualisation/model";

/** A heading and a plain note, shown as typed: no border, no background. */
export function TextCard({
	card,
	actions,
}: {
	card: Pick<TextCardContent, "heading" | "note">;
	/** The grip and the ⋯ menu, shown at the top right on hover and focus. */
	actions?: ReactNode;
}) {
	return (
		<section
			aria-label={card.heading}
			className="relative flex size-full min-w-0 flex-col gap-0.5 overflow-hidden px-1 pt-2"
		>
			<h2 className="truncate pe-14 font-semibold text-lg">{card.heading}</h2>
			{card.note && (
				<p className="wrap-anywhere whitespace-pre-wrap text-foreground-secondary text-sm">
					{card.note}
				</p>
			)}
			{actions && (
				<div className="absolute end-1 top-1 flex gap-0.5 opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100">
					{actions}
				</div>
			)}
		</section>
	);
}
