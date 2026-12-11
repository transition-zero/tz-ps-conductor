import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import {
	FLOATING_SELECT,
	NO_PLACEHOLDER,
	RESTING_INPUT,
} from "@/features/forms/constants";
import { FloatingField } from "@/features/forms/floating-field";
import { NEW_PROJECT } from "@/features/networks/constants";
import type { NetworkDestination } from "@/features/networks/use-network-destination";
import { FieldError } from "@/ui/field";
import { PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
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
						<FloatingField
							htmlFor={`${id}-framework`}
							label={t`Framework`}
							invalid={false}
						>
							<Select
								value={field.state.value}
								disabled={disabled || frameworksPending}
								items={frameworkNames.map((name) => ({
									value: name,
									label: name,
								}))}
								onValueChange={(value) => value && field.handleChange(value)}
							>
								<SelectTrigger
									id={`${id}-framework`}
									className={FLOATING_SELECT}
								>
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
						</FloatingField>
					)}
				</form.Field>
			)}
			<div className="grid gap-4">
				<form.Field name="project">
					{(field) => (
						<FloatingField
							htmlFor={`${id}-project`}
							label={t`Project`}
							invalid={false}
						>
							<Select
								value={field.state.value}
								disabled={disabled || projectsPending}
								items={[
									...choices.map((name) => ({ value: name, label: name })),
									{ value: NEW_PROJECT, label: t`New project` },
								]}
								onValueChange={(value) => value && field.handleChange(value)}
							>
								<SelectTrigger id={`${id}-project`} className={FLOATING_SELECT}>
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
						</FloatingField>
					)}
				</form.Field>
				{isNewProject && (
					<form.Field name="projectName">
						{(field) => (
							<FloatingField
								rests
								htmlFor={`${id}-project-name`}
								label={t`Project name`}
								invalid={projectNameError !== undefined}
								below={
									projectNameError !== undefined && (
										<FieldError
											id={`${id}-project-name-error`}
											className="text-xs"
										>
											{projectNameError}
										</FieldError>
									)
								}
							>
								<Input
									id={`${id}-project-name`}
									className={RESTING_INPUT}
									required
									disabled={disabled}
									value={field.state.value}
									placeholder={NO_PLACEHOLDER}
									aria-invalid={projectNameError !== undefined}
									aria-describedby={
										projectNameError ? `${id}-project-name-error` : undefined
									}
									onFocus={(event) => event.currentTarget.select()}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</FloatingField>
						)}
					</form.Field>
				)}
			</div>
		</>
	);
}
