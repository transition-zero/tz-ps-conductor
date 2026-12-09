import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { formatValue, isValueObject } from "@/features/workflows/values";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Switch } from "@/ui/switch";

/** Asks for the value of each input before a run: those with no default, or all of them. */
export function RunValuesDialog() {
	const request = useEditorStore((state) => state.runRequest);
	const open = request?.askValues === true;
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) useEditorStore.setState({ runRequest: undefined });
			}}
		>
			<DialogContent className="sm:max-w-120">
				{open && <RunValuesForm />}
			</DialogContent>
		</Dialog>
	);
}

function startingText(variable: WorkflowVariable): string {
	const held = variable.default;
	if (held === undefined || held === null) return "";
	if (isValueObject(held) && typeof held.name === "string") return held.name;
	return typeof held === "string" ? held : formatValue(held);
}

function RunValuesForm() {
	const { t } = useLingui();
	const {
		form: workflow,
		startRun,
		networks,
		project,
		isDirty,
		stored,
	} = useEditor();
	const request = useEditorStore((state) => state.runRequest);
	const variables = workflow.variables;
	const form = useForm({
		defaultValues: Object.fromEntries(
			variables.map((variable) => [variable.name, startingText(variable)]),
		) as Record<string, string>,
		onSubmit: ({ value }) => {
			const values: Record<string, unknown> = {};
			for (const variable of variables) {
				const text = value[variable.name] ?? "";
				if (text === "") continue;
				values[variable.name] =
					variable.type === "NetworkRef"
						? { project, name: text }
						: variable.type === "bool"
							? text === "true"
							: variable.type === "int" || variable.type === "float"
								? Number(text)
								: text;
			}
			startRun({ ...request, askValues: false, values });
		},
	});
	return (
		<form
			noValidate
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`Run with these inputs`}</DialogTitle>
				<DialogDescription>
					{t`An input left empty takes its default.`}
				</DialogDescription>
			</DialogHeader>
			{variables.map((variable) => (
				<form.Field
					key={variable.name}
					name={variable.name}
					validators={{
						onSubmit: ({ value }) =>
							value === "" && variable.default === undefined
								? t`${variable.name} has no default; give it a value.`
								: variable.type === "int" || variable.type === "float"
									? value !== "" && !Number.isFinite(Number(value))
										? t`Give a number.`
										: undefined
									: undefined,
					}}
				>
					{(field) => (
						<div className="grid gap-1.5">
							<Label
								htmlFor={`run-value-${variable.name}`}
								className="font-mono text-xs"
							>
								{variable.name}
								<span className="font-sans text-foreground-faint">{` · ${variable.type}`}</span>
							</Label>
							{variable.type === "NetworkRef" ? (
								<Select
									value={field.state.value}
									onValueChange={(next) =>
										field.handleChange(String(next ?? ""))
									}
								>
									<SelectTrigger
										id={`run-value-${variable.name}`}
										className="w-full"
									>
										<SelectValue placeholder={t`Choose a network`} />
									</SelectTrigger>
									<SelectContent>
										{networks.map(({ name }) => (
											<SelectItem key={name} value={name}>
												{name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							) : variable.type === "bool" ? (
								<Switch
									id={`run-value-${variable.name}`}
									checked={field.state.value === "true"}
									onCheckedChange={(checked) =>
										field.handleChange(checked ? "true" : "false")
									}
								/>
							) : (
								<Input
									id={`run-value-${variable.name}`}
									value={field.state.value}
									inputMode={
										variable.type === "int" || variable.type === "float"
											? "decimal"
											: undefined
									}
									onChange={(event) => field.handleChange(event.target.value)}
									onBlur={field.handleBlur}
								/>
							)}
							{field.state.meta.errors.length > 0 && (
								<span role="alert" className="text-xs text-destructive">
									{String(field.state.meta.errors[0])}
								</span>
							)}
						</div>
					)}
				</form.Field>
			))}
			<DialogFooter>
				<Button
					type="button"
					variant="ghost"
					size="lg"
					onClick={() => useEditorStore.setState({ runRequest: undefined })}
				>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg">
					{isDirty || stored === undefined ? t`Save and run` : t`Run`}
				</Button>
			</DialogFooter>
		</form>
	);
}
