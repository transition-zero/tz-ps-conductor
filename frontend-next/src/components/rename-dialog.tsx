import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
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
	kind: "network" | "project";
	name: string;
	onRename: (name: string) => void;
}

export function RenameDialog({
	open,
	onOpenChange,
	...form
}: RenameDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				{open && <RenameForm {...form} onDone={() => onOpenChange(false)} />}
			</DialogContent>
		</Dialog>
	);
}

function RenameForm({
	kind,
	name,
	onRename,
	onDone,
}: Pick<RenameDialogProps, "kind" | "name" | "onRename"> & {
	onDone: () => void;
}) {
	const { t } = useLingui();
	const form = useForm({
		defaultValues: { name },
		onSubmit: ({ value }) => {
			onRename(value.name.trim());
			onDone();
		},
	});
	const isSame = (value: string) =>
		value.trim() === "" || value.trim() === name;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (!isSame(form.state.values.name)) void form.handleSubmit();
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
					<div className="grid gap-1.5">
						<Label htmlFor="rename-name">{t`Name`}</Label>
						<Input
							id="rename-name"
							required
							value={field.state.value}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.target.value)}
						/>
					</div>
				)}
			</form.Field>
			<form.Subscribe selector={(state) => isSame(state.values.name)}>
				{(same) => (
					<DialogFooter>
						<Button type="button" variant="ghost" size="lg" onClick={onDone}>
							{t`Cancel`}
						</Button>
						<Button type="submit" size="lg" disabled={same}>
							{t`Rename`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
