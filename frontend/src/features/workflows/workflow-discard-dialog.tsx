import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";

export function WorkflowDiscardDialog({
	open,
	onOpenChange,
	name,
	edits,
	onDiscard,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	name: string;
	edits: number;
	onDiscard: () => void;
}) {
	const { t } = useLingui();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-130">
				<DialogHeader>
					<DialogTitle>{t`Discard your changes?`}</DialogTitle>
					<DialogDescription>
						{t`${plural(edits, {
							one: `Your # change to ${name} is lost.`,
							other: `Your # changes to ${name} are lost.`,
						})}`}{" "}
						{t`This cannot be undone.`}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						size="lg"
						onClick={() => onOpenChange(false)}
					>
						{t`Keep editing`}
					</Button>
					<Button
						type="button"
						variant="destructive"
						size="lg"
						onClick={() => {
							onOpenChange(false);
							onDiscard();
						}}
					>
						{t`Discard`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
