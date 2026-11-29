import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useId, useState } from "react";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

export function SetCellsDialog({
	cells,
	onClose,
	onSet,
}: {
	// How many cells it sets; undefined while it is closed.
	cells: number | undefined;
	onClose: () => void;
	onSet: (text: string) => void;
}) {
	// The count it opened with, kept while it closes.
	const [shown, setShown] = useState(cells);
	if (cells !== undefined && cells !== shown) setShown(cells);
	return (
		<Dialog
			open={cells !== undefined}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			onOpenChangeComplete={(open) => {
				if (!open) setShown(undefined);
			}}
		>
			<DialogContent>
				<SetCellsForm
					cells={shown ?? 0}
					onSet={(text) => {
						onSet(text);
						onClose();
					}}
					onCancel={onClose}
				/>
			</DialogContent>
		</Dialog>
	);
}

function SetCellsForm({
	cells,
	onSet,
	onCancel,
}: {
	cells: number;
	onSet: (text: string) => void;
	onCancel: () => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const form = useForm({
		defaultValues: { text: "" },
		onSubmit: ({ value }) => onSet(value.text),
	});
	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`Set selected cells`}</DialogTitle>
				<DialogDescription>
					{plural(cells, {
						one: "One value for the # selected cell.",
						other: "One value for the # selected cells.",
					})}
				</DialogDescription>
			</DialogHeader>
			<form.Field name="text">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor={id}>{t`Value`}</Label>
						<Input
							id={id}
							autoFocus
							value={field.state.value}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.target.value)}
							className="tabular-nums"
						/>
					</div>
				)}
			</form.Field>
			<DialogFooter>
				<Button type="button" variant="ghost" size="lg" onClick={onCancel}>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg">
					{t`Set`}
				</Button>
			</DialogFooter>
		</form>
	);
}
