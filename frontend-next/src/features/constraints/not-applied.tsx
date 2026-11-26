import { useLingui } from "@lingui/react/macro";
import { Badge } from "@/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

/** A global constraint the solve did not apply; its reason, when it has one, opens on hover, click or Enter. */
export function NotApplied({ detail }: { detail: string | null }) {
	const { t } = useLingui();
	const label = t`Not applied`;
	if (detail === null) return <Badge variant="outline">{label}</Badge>;
	return (
		<Popover>
			<PopoverTrigger
				openOnHover
				render={
					<button
						type="button"
						className="flex shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
					/>
				}
			>
				<Badge variant="outline">{label}</Badge>
			</PopoverTrigger>
			<PopoverContent className="max-w-xs text-sm">{detail}</PopoverContent>
		</Popover>
	);
}
