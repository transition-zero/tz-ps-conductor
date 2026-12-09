import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { NEW_PROJECT } from "@/features/networks/constants";
import type { NetworkDestination } from "@/features/networks/use-network-destination";
import { FieldError } from "@/ui/field";
import { PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";

export function NetworkDestinationFields({
	destination,
	framework = true,
	disabled = false,
}: {
	destination: NetworkDestination;
	framework?: boolean;
	disabled?: boolean;
}) {
	const { t } = useLingui();
	const id = useId();
	const {
		form,
		isNewProject,
		choices,
		frameworkNames,
		projectNameError,
		projectsPending,
		frameworksPending,
	} = destination;
	return (
		<>
			{framework && frameworkNames.length > 1 && (
				<form.Field name="framework">
					{(field) => (
						<div className="grid gap-1.5">
							<Label htmlFor={`${id}-framework`}>{t`Framework`}</Label>
							<Select
								value={field.state.value}
								disabled={disabled || frameworksPending}
								items={frameworkNames.map((name) => ({
									value: name,
									label: name,
								}))}
								onValueChange={(value) => value && field.handleChange(value)}
							>
								<SelectTrigger id={`${id}-framework`}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{frameworkNames.map((name) => (
										<SelectItem key={name} value={name}>
											{name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					)}
				</form.Field>
			)}
			<div className="grid grid-cols-2 gap-4">
				<form.Field name="project">
					{(field) => (
						<div className="grid gap-1.5">
							<Label htmlFor={`${id}-project`}>{t`Project`}</Label>
							<Select
								value={field.state.value}
								disabled={disabled || projectsPending}
								items={[
									...choices.map((name) => ({ value: name, label: name })),
									{ value: NEW_PROJECT, label: t`New project` },
								]}
								onValueChange={(value) => value && field.handleChange(value)}
							>
								<SelectTrigger id={`${id}-project`} className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{choices.map((name) => (
										<SelectItem key={name} value={name}>
											{name}
										</SelectItem>
									))}
									<SelectItem value={NEW_PROJECT}>
										<PlusIcon />
										{t`New project`}
									</SelectItem>
								</SelectContent>
							</Select>
						</div>
					)}
				</form.Field>
				{isNewProject && (
					<form.Field name="projectName">
						{(field) => (
							<div className="grid gap-1.5">
								<Label htmlFor={`${id}-project-name`}>{t`Project name`}</Label>
								<Input
									id={`${id}-project-name`}
									required
									disabled={disabled}
									value={field.state.value}
									aria-invalid={projectNameError !== undefined}
									aria-describedby={
										projectNameError ? `${id}-project-name-error` : undefined
									}
									onFocus={(event) => event.currentTarget.select()}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
								{projectNameError !== undefined && (
									<FieldError
										id={`${id}-project-name-error`}
										className="text-xs"
									>
										{projectNameError}
									</FieldError>
								)}
							</div>
						)}
					</form.Field>
				)}
			</div>
		</>
	);
}
