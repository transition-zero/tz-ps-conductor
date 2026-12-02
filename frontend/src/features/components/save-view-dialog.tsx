import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useId, useState } from "react";
import { sameName } from "@/features/components/use-saved-views";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

export interface SaveViewNaming {
	// The view being renamed, or none for a new one.
	renaming: string | undefined;
	// A new one for each opening, so each starts from its own name.
	serial: number;
}

export interface SaveViewDialogProps {
	open: boolean;
	naming: SaveViewNaming;
	// The type's saved views, which a name may replace once the person agrees.
	names: readonly string[];
	onOpenChange: (open: boolean) => void;
	onSave: (name: string) => void;
	onRename: (from: string, to: string) => void;
}

export function SaveViewDialog({
	open,
	naming,
	onOpenChange,
	...form
}: SaveViewDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<SaveViewForm
					key={naming.serial}
					naming={naming}
					{...form}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function SaveViewForm({
	naming: { renaming },
	names,
	onSave,
	onRename,
	onDone,
}: Pick<SaveViewDialogProps, "naming" | "names" | "onSave" | "onRename"> & {
	onDone: () => void;
}) {
	const { t } = useLingui();
	const id = useId();
	// The view the typed name would replace, once the person has been told.
	const [replacing, setReplacing] = useState<string>();
	const taken = (name: string) =>
		names.find((each) => each !== renaming && sameName(each, name));
	const unchanged = (value: string) =>
		value.trim() === "" || value.trim() === renaming;
	const form = useForm({
		defaultValues: { name: renaming ?? "" },
		onSubmit: ({ value }) => {
			const name = value.name.trim();
			const other = taken(name);
			if (other !== undefined && other !== replacing) {
				setReplacing(other);
				return;
			}
			if (renaming === undefined) onSave(name);
			else onRename(renaming, name);
			onDone();
		},
	});
	const error = `${id}-error`;
	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (!unchanged(form.state.values.name)) void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>
					{renaming === undefined ? t`Save view` : t`Rename view`}
				</DialogTitle>
			</DialogHeader>
			<form.Field name="name">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor={id}>{t`Name`}</Label>
						<Input
							id={id}
							required
							value={field.state.value}
							aria-describedby={replacing === undefined ? undefined : error}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setReplacing(undefined);
								field.handleChange(event.target.value);
							}}
						/>
						{replacing !== undefined && (
							<p id={error} role="alert" className="text-xs text-destructive">
								{t`A view named ${replacing} already exists.`}
							</p>
						)}
					</div>
				)}
			</form.Field>
			<form.Subscribe selector={(state) => unchanged(state.values.name)}>
				{(isUnchanged) => (
					<DialogFooter>
						<Button type="button" variant="ghost" size="lg" onClick={onDone}>
							{t`Cancel`}
						</Button>
						<Button type="submit" size="lg" disabled={isUnchanged}>
							{replacing !== undefined
								? t`Replace`
								: renaming === undefined
									? t`Save`
									: t`Rename`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
