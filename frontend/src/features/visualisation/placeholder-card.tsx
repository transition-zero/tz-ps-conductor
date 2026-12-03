import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

/** A card of a kind this build does not draw, in its place on the dashboard. */
export function PlaceholderCard({
	label,
	handle,
	menu,
}: {
	label: string;
	handle?: ReactNode;
	menu?: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<figure className="group/placeholder relative flex size-full min-h-0 flex-col gap-1 overflow-hidden rounded-lg border border-border-strong border-dashed bg-muted p-5">
			<figcaption className="truncate pe-14 text-muted-foreground text-sm">
				{label}
			</figcaption>
			<span className="text-foreground-secondary text-xs">
				{t`This card needs a newer version of Conductor.`}
			</span>
			{(handle || menu) && (
				<div className="absolute end-3 top-3 flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/placeholder:opacity-100">
					{handle}
					{menu}
				</div>
			)}
		</figure>
	);
}
