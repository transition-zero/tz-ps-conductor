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

export function WorkflowLeaveDialog({
	open,
	edits,
	onStay,
	onLeave,
}: {
	open: boolean;
	edits: number;
	onStay: () => void;
	onLeave: () => void;
}) {
	const { t } = useLingui();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onStay();
			}}
		>
			<DialogContent className="sm:max-w-130">
				<DialogHeader>
					<DialogTitle>{t`Leave without saving?`}</DialogTitle>
					<DialogDescription>
						{t`${plural(edits, {
							one: "Your # change stays in this browser, and the workflow opens with it next time.",
							other:
								"Your # changes stay in this browser, and the workflow opens with them next time.",
						})}`}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button type="button" variant="outline" size="lg" onClick={onStay}>
						{t`Stay`}
					</Button>
					<Button type="button" size="lg" onClick={onLeave}>
						{t`Leave`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
