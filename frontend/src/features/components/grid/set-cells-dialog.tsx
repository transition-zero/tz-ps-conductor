import { useState } from "react";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Input } from "#/ui/components/input";

export function SetCellsDialog({
	open,
	onClose,
	onSet,
}: {
	open: boolean;
	onClose: () => void;
	onSet: (text: string) => void;
}) {
	const [text, setText] = useState("");
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) {
					onClose();
				}
				setText("");
			}}
		>
			<DialogContent className="sm:max-w-xs">
				<DialogHeader>
					<DialogTitle>Set selected cells</DialogTitle>
				</DialogHeader>
				<form
					className="flex gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						onSet(text);
						setText("");
						onClose();
					}}
				>
					<Input
						aria-label="Value"
						value={text}
						onChange={(event) => setText(event.target.value)}
						className="h-8"
					/>
					<Button type="submit">Set</Button>
				</form>
			</DialogContent>
		</Dialog>
	);
}
