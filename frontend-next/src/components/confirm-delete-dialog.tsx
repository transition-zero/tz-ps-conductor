import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Trash2Icon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

interface ConfirmDeleteDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	kind: "network" | "project";
	name: string;
	networks?: number;
	onDelete: () => Promise<string | undefined>;
}

export function ConfirmDeleteDialog({
	open,
	onOpenChange,
	...form
}: ConfirmDeleteDialogProps) {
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
					<ConfirmDeleteForm
						{...form}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function ConfirmDeleteForm({
	kind,
	name,
	networks = 0,
	onDelete,
	onSubmittingChange,
	onDone,
}: Pick<ConfirmDeleteDialogProps, "kind" | "name" | "networks" | "onDelete"> & {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const [refusal, setRefusal] = useState<string>();
	const form = useForm({
		defaultValues: { typed: "" },
		onSubmit: async () => {
			setRefusal(undefined);
			onSubmittingChange(true);
			try {
				const refused = await onDelete();
				if (refused === undefined) onDone();
				else setRefusal(refused);
			} finally {
				onSubmittingChange(false);
			}
		},
	});
	const typed = kind === "project" && networks > 0 ? name : undefined;
	const body =
		kind === "network"
			? t`This cannot be undone. The network and all its versions are removed.`
			: networks > 0
				? t`This deletes ${name} and its ${plural(networks, { one: "# network", other: "# networks" })}, with all their versions. It cannot be undone.`
				: t`This cannot be undone. The project and its description are removed.`;
	const isConfirmed = (value: string) => typed === undefined || value === typed;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (!form.state.isSubmitting && isConfirmed(form.state.values.typed))
					void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`Delete ${name}?`}</DialogTitle>
				<DialogDescription>{body}</DialogDescription>
			</DialogHeader>
			{refusal !== undefined && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{refusal}
				</p>
			)}
			{typed !== undefined && (
				<form.Field name="typed">
					{(field) => (
						<div className="grid gap-1.5">
							<Label htmlFor="confirm-delete-typed">{t`Type ${typed} to confirm`}</Label>
							<Input
								id="confirm-delete-typed"
								value={field.state.value}
								autoComplete="off"
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</div>
					)}
				</form.Field>
			)}
			<form.Subscribe
				selector={(state) =>
					[isConfirmed(state.values.typed), state.isSubmitting] as const
				}
			>
				{([confirmed, submitting]) => (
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
						<Button
							type="submit"
							variant="destructive"
							size="lg"
							disabled={!confirmed || submitting}
						>
							<Trash2Icon />
							{t`Delete`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
