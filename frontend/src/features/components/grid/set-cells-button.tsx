import { CursorTextIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "#/ui/components/popover";

export function SetCellsButton({
	disabled,
	onSet,
}: {
	disabled: boolean;
	onSet: (text: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const [text, setText] = useState("");
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setText("");
			}}
		>
			<PopoverTrigger
				render={<Button variant="outline" size="sm" disabled={disabled} />}
			>
				<CursorTextIcon data-icon="inline-start" />
				Set selected cells
			</PopoverTrigger>
			<PopoverContent align="end" className="w-64">
				<PopoverTitle>Set selected cells</PopoverTitle>
				<form
					className="flex gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						onSet(text);
						setOpen(false);
					}}
				>
					<Input
						aria-label="Value"
						value={text}
						onChange={(event) => setText(event.target.value)}
						className="h-7 text-xs"
					/>
					<Button type="submit" size="sm">
						Set
					</Button>
				</form>
			</PopoverContent>
		</Popover>
	);
}
