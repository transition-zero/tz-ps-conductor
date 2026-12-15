import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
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

interface RenameDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	kind: "network" | "project";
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
				<RenameForm
					{...form}
					onSubmittingChange={setSubmitting}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function RenameForm({
	kind,
	name,
	onRename,
	onSubmittingChange,
	onDone,
}: Pick<RenameDialogProps, "kind" | "name" | "onRename"> & {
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
			try {
				const refused = await onRename(value.name.trim());
				if (refused === undefined) onDone();
				else setRefusal(refused);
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
				<DialogTitle>
					{kind === "network" ? t`Rename network` : t`Rename project`}
				</DialogTitle>
			</DialogHeader>
			<form.Field name="name">
				{(field) => (
					<FloatingField
						htmlFor="rename-name"
						label={t`Name`}
						invalid={refusal !== undefined}
						below={
							refusal !== undefined && (
								<p
									id="rename-name-error"
									role="alert"
									className="text-xs text-destructive"
								>
									{refusal}
								</p>
							)
						}
					>
						<Input
							id="rename-name"
							className="h-11.5 rounded-lg px-3"
							required
							value={field.state.value}
							aria-invalid={refusal !== undefined}
							aria-describedby={
								refusal !== undefined ? "rename-name-error" : undefined
							}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setRefusal(undefined);
								field.handleChange(event.target.value);
							}}
						/>
					</FloatingField>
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
