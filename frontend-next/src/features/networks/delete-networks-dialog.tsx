import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { useRef } from "react";
import { useRelativeTime } from "@/lib/relative-time";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";

const SHOWN = 6;

export function DeleteNetworksDialog({
	open,
	networks,
	onOpenChange,
	onDelete,
	finalFocus,
}: {
	open: boolean;
	networks: NetworkSummary[];
	onOpenChange: (open: boolean) => void;
	onDelete: (networks: NetworkSummary[]) => void;
	finalFocus: () => boolean;
}) {
	const { t, i18n } = useLingui();
	const relative = useRelativeTime();
	const cancel = useRef<HTMLButtonElement>(null);
	const count = networks.length;
	const more = i18n.number(count - SHOWN);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent initialFocus={cancel} finalFocus={finalFocus}>
				<DialogHeader>
					<DialogTitle>
						{t`Delete ${plural(count, { one: "# network", other: "# networks" })}`}
					</DialogTitle>
				</DialogHeader>
				<ul className="rounded-md bg-background py-1 text-sm">
					{networks.slice(0, SHOWN).map((network) => {
						const updated = relative(network.updated_at);
						return (
							<li
								key={network.name}
								className="flex items-center justify-between gap-4 px-4 py-2"
							>
								<span className="min-w-0 truncate">{network.name}</span>
								<span className="shrink-0 text-foreground-secondary">
									{t`Updated ${updated}`}
								</span>
							</li>
						);
					})}
					{count > SHOWN && (
						<li className="px-4 py-2 text-muted-foreground">{t`and ${more} more`}</li>
					)}
				</ul>
				<DialogDescription className="text-sm/relaxed text-foreground-secondary">
					{count === 1
						? t`It is deleted with every version. Its runs are kept. This cannot be undone.`
						: t`Each is deleted with every version. Their runs are kept. This cannot be undone.`}
				</DialogDescription>
				<DialogFooter>
					<Button
						variant="destructive"
						size="lg"
						className="me-auto"
						onClick={() => onDelete(networks)}
					>
						{t`Delete`}
					</Button>
					<Button ref={cancel} size="lg" onClick={() => onOpenChange(false)}>
						{t`Cancel`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
