import { useLingui } from "@lingui/react/macro";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";

// Discard your input?, asked before a panel holding input closes or moves on.
export function DiscardDialog({
	open,
	onKeep,
	onDiscard,
}: {
	open: boolean;
	onKeep: () => void;
	onDiscard: () => void;
}) {
	const { t } = useLingui();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onKeep();
			}}
		>
			<DialogContent showCloseButton={false} className="sm:max-w-100">
				<DialogHeader>
					<DialogTitle>{t`Discard your input?`}</DialogTitle>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={onKeep}>
						{t`Keep editing`}
					</Button>
					<Button variant="destructive" onClick={onDiscard}>
						{t`Discard`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
