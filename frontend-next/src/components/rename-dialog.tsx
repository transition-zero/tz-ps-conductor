import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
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

interface RenameDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	name: string;
	onRename: (name: string) => Promise<string | undefined>;
}

export function RenameDialog({
	open,
	onOpenChange,
	...form
}: RenameDialogProps) {
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) onOpenChange(next);
			}}
		>
			<DialogContent showCloseButton={!submitting}>
				{open && (
					<RenameForm
						{...form}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function RenameForm({
	title,
	name,
	onRename,
	onSubmittingChange,
	onDone,
}: Pick<RenameDialogProps, "title" | "name" | "onRename"> & {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const [refusal, setRefusal] = useState<string>();
	const form = useForm({
		defaultValues: { name },
		onSubmit: async ({ value }) => {
			setRefusal(undefined);
			onSubmittingChange(true);
			const to = value.name.trim();
			try {
				const refused = await onRename(to);
				if (refused === undefined) onDone();
				else if (form.state.values.name.trim() === to) setRefusal(refused);
			} finally {
				onSubmittingChange(false);
			}
		},
	});
	const isSame = (value: string) =>
		value.trim() === "" || value.trim() === name;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (!form.state.isSubmitting && !isSame(form.state.values.name))
					void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{title}</DialogTitle>
			</DialogHeader>
			<form.Field name="name">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor="rename-name">{t`Name`}</Label>
						<Input
							id="rename-name"
							required
							value={field.state.value}
							aria-invalid={refusal !== undefined}
							aria-describedby={refusal ? "rename-name-error" : undefined}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setRefusal(undefined);
								field.handleChange(event.target.value);
							}}
						/>
						{refusal !== undefined && (
							<p
								id="rename-name-error"
								role="alert"
								className="text-xs text-destructive"
							>
								{refusal}
							</p>
						)}
					</div>
				)}
			</form.Field>
			<form.Subscribe
				selector={(state) =>
					[isSame(state.values.name), state.isSubmitting] as const
				}
			>
				{([same, submitting]) => (
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							size="lg"
							disabled={submitting}
							onClick={onDone}
						>
							{t`Cancel`}
						</Button>
						<Button type="submit" size="lg" disabled={same || submitting}>
							{t`Rename`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
