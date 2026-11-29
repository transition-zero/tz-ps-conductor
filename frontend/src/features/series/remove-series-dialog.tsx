import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";

export function RemoveSeriesDialog({
	open,
	onOpenChange,
	attribute,
	component,
	leavesUnset,
	backTo,
	onRemove,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	attribute: string;
	component: string;
	// Whether the saved version holds the series, so removing it leaves the attribute unset.
	leavesUnset: boolean;
	// The value the attribute falls back to, where removing a draft-only series leaves one.
	backTo: string | undefined;
	// Answers once the draft's write of the removal has settled.
	onRemove: () => Promise<unknown>;
}) {
	const { t } = useLingui();
	const [busy, setBusy] = useState(false);
	const asked = useRef(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next && busy) return;
				onOpenChange(next);
			}}
		>
			<DialogContent showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>{t`Remove the ${attribute} series of ${component}?`}</DialogTitle>
					<DialogDescription>
						{leavesUnset || backTo === undefined
							? t`Goes into your draft. ${attribute} is left unset; Undo brings the series back.`
							: t`Goes into your draft. ${attribute} goes back to ${backTo}; Undo brings the series back.`}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						size="lg"
						disabled={busy}
						onClick={() => {
							onOpenChange(false);
						}}
					>
						{t`Keep it`}
					</Button>
					<Button
						type="button"
						variant="destructive"
						size="lg"
						disabled={busy}
						onClick={() => {
							if (asked.current) return;
							asked.current = true;
							setBusy(true);
							void onRemove().then(() => {
								asked.current = false;
								setBusy(false);
								onOpenChange(false);
							});
						}}
					>
						{t`Remove series`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
