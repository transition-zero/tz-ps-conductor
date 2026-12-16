import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { type RefObject, useId, useState } from "react";
import {
	type SavedView,
	sameName,
} from "@/features/components/use-saved-views";
import { FloatingField } from "@/features/forms/floating-field";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";

export interface SaveViewNaming {
	// The view being renamed, as it was when the dialog opened, or none for a new one.
	renaming: SavedView | undefined;
	// A new one for each opening, so each starts from its own name.
	serial: number;
}

export interface SaveViewDialogProps {
	open: boolean;
	naming: SaveViewNaming;
	// The names the View menu gives its own entries, which a saved view may not take.
	reserved: readonly string[];
	onOpenChange: (open: boolean) => void;
	// Where focus goes on close, as the control that opened it may be gone by then.
	finalFocus?: RefObject<HTMLElement | null>;
	// Each writes once `replacing` is the view the name would replace, and otherwise
	// answers that view, which the person is then asked about.
	onSave: (name: string, replacing?: SavedView) => SavedView | undefined;
	onRename: (
		from: SavedView,
		to: string,
		replacing?: SavedView,
	) => SavedView | undefined;
}

export function SaveViewDialog({
	open,
	naming,
	onOpenChange,
	finalFocus,
	...form
}: SaveViewDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent finalFocus={finalFocus}>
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
	reserved,
	onSave,
	onRename,
	onDone,
}: Pick<SaveViewDialogProps, "naming" | "reserved" | "onSave" | "onRename"> & {
	onDone: () => void;
}) {
	const { t } = useLingui();
	const id = useId();
	// The view the typed name would replace, once the person has been told, and how many
	// times they have been, so a question asked again is announced again.
	const [replacing, setReplacing] = useState<SavedView>();
	const [asked, setAsked] = useState(0);
	const [refused, setRefused] = useState<string>();
	const taken = replacing?.name;
	const unchanged = (value: string) =>
		value.trim() === "" || value.trim() === renaming?.name;
	const form = useForm({
		defaultValues: { name: renaming?.name ?? "" },
		onSubmit: ({ value }) => {
			const name = value.name.trim();
			if (reserved.some((each) => sameName(each, name))) {
				setRefused(name);
				setAsked(asked + 1);
				return;
			}
			const other =
				renaming === undefined
					? onSave(name, replacing)
					: onRename(renaming, name, replacing);
			if (other === undefined) onDone();
			else {
				setReplacing(other);
				setAsked(asked + 1);
			}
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
					<FloatingField
						htmlFor={id}
						label={t`Name`}
						invalid={replacing !== undefined || refused !== undefined}
						below={
							(replacing !== undefined || refused !== undefined) && (
								<p
									key={asked}
									id={error}
									role="alert"
									className="text-xs text-destructive"
								>
									{refused !== undefined
										? t`${refused} is a name the View menu already uses.`
										: t`A view named ${taken} already exists.`}
								</p>
							)
						}
					>
						<Input
							id={id}
							className="h-11.5 rounded-lg px-3"
							required
							maxLength={80}
							value={field.state.value}
							aria-describedby={
								replacing === undefined && refused === undefined
									? undefined
									: error
							}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setReplacing(undefined);
								setRefused(undefined);
								field.handleChange(event.target.value);
							}}
						/>
					</FloatingField>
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
