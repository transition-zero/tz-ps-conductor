import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";

type DialogPopupProps = ComponentProps<typeof DialogContent>;

export function DiscardDialog({
	open,
	onKeep,
	onDiscard,
	finalFocus,
}: {
	open: boolean;
	onKeep: () => void;
	onDiscard: () => void;
	finalFocus?: DialogPopupProps["finalFocus"];
}) {
	const { t } = useLingui();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onKeep();
			}}
		>
			<DialogContent
				showCloseButton={false}
				className="sm:max-w-100"
				finalFocus={finalFocus}
			>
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
