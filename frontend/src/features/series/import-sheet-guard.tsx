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
import { listed } from "./import-sheet";

/** Asks before an import writes a version over draft edits to the series it replaces. */
export function ImportSheetGuard({
	open,
	onOpenChange,
	attribute,
	components,
	cells,
	busy,
	refused,
	onDiscard,
	onSave,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	attribute: string;
	// The components whose series of `attribute` the draft edits.
	components: readonly string[];
	cells: number;
	busy: boolean;
	// Why the draft refused the last Discard.
	refused: string | undefined;
	onDiscard: () => void;
	onSave: () => void;
}) {
	const { t } = useLingui();
	const names = listed(components);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !busy) onOpenChange(next);
			}}
		>
			<DialogContent showCloseButton={false} role="alertdialog">
				<DialogHeader>
					<DialogTitle>
						{plural(components.length, {
							one: "Unsaved edits to # series this import replaces",
							other: "Unsaved edits to # series this import replaces",
						})}
					</DialogTitle>
					<DialogDescription>
						{cells === 0
							? t`The draft removes the ${attribute} series of ${names}. Writing a new version first would leave that out of date.`
							: plural(cells, {
									one: `# cell of ${attribute} in ${names} is in the draft. Writing a new version first would leave it out of date.`,
									other: `# cells of ${attribute} in ${names} are in the draft. Writing a new version first would leave them out of date.`,
								})}
					</DialogDescription>
				</DialogHeader>
				{refused !== undefined && (
					<p role="alert" className="m-0 text-sm text-destructive">
						{refused}
					</p>
				)}
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						size="lg"
						disabled={busy}
						onClick={() => onOpenChange(false)}
					>
						{t`Cancel`}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="lg"
						disabled={busy}
						onClick={onDiscard}
					>
						{t`Discard edits`}
					</Button>
					<Button type="button" size="lg" disabled={busy} onClick={onSave}>
						{t`Save draft…`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
