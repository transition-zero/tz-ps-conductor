import { useLingui } from "@lingui/react/macro";
import { useStore } from "@tanstack/react-form";
import { useEffect, useId, useRef, useState } from "react";
import {
	NO_PLACEHOLDER,
	RESTING_INPUT,
	RESTING_TEXTAREA,
} from "@/features/forms/constants";
import { FloatingField } from "@/features/forms/floating-field";
import { NetworkDestinationFields } from "@/features/networks/network-destination-fields";
import type { NewNetworkFieldsState } from "@/features/networks/use-new-network-fields";
import { FieldError } from "@/ui/field";
import { InfoIcon, PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Textarea } from "@/ui/textarea";

/** While its tab is active and the name is untouched, the name follows `suggestion`. */
export function NewNetworkFields({
	fields,
	active,
	suggestion,
	autoFocus,
	framework = true,
	projectFirst = false,
}: {
	fields: NewNetworkFieldsState;
	active: boolean;
	suggestion?: string;
	autoFocus?: boolean;
	framework?: boolean;
	projectFirst?: boolean;
}) {
	const { t } = useLingui();
	const id = useId();
	const { form, destination, descriptionOpen, setDescriptionOpen, nameError } =
		fields;
	const [descriptionAdded, setDescriptionAdded] = useState(false);
	const name = useStore(form.store, (state) => state.values.name);
	const nameIsSuggested = useStore(
		form.store,
		(state) => !state.fieldMeta.name?.isDirty,
	);

	useEffect(() => {
		if (
			active &&
			suggestion !== undefined &&
			nameIsSuggested &&
			name !== suggestion
		)
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
	}, [form, active, suggestion, nameIsSuggested, name]);

	const nameInput = useRef<HTMLInputElement>(null);
	const nameSelected = useRef(false);
	useEffect(() => {
		if (!autoFocus || nameSelected.current || !nameIsSuggested || name === "")
			return;
		nameSelected.current = true;
		nameInput.current?.select();
	}, [autoFocus, nameIsSuggested, name]);

	const descriptionLabel = (
		<>
			{t`Description`}{" "}
			<span className="text-foreground-secondary">{t`(optional)`}</span>
		</>
	);
	const where = (
		<NetworkDestinationFields destination={destination} framework={framework} />
	);

	return (
		<>
			{projectFirst && where}
			<form.Field name="name">
				{(field) => (
					<FloatingField
						rests
						htmlFor={`${id}-name`}
						label={t`Name`}
						invalid={nameError !== undefined}
						below={
							nameError !== undefined && (
								<FieldError id={`${id}-name-error`} className="text-xs">
									{nameError}
								</FieldError>
							)
						}
					>
						<Input
							id={`${id}-name`}
							ref={nameInput}
							className={RESTING_INPUT}
							required
							autoFocus={autoFocus}
							value={field.state.value}
							placeholder={NO_PLACEHOLDER}
							aria-invalid={nameError !== undefined}
							aria-describedby={nameError ? `${id}-name-error` : undefined}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.target.value)}
						/>
					</FloatingField>
				)}
			</form.Field>
			{descriptionOpen ? (
				<form.Field name="description">
					{(field) => (
						<FloatingField
							rests
							htmlFor={`${id}-description`}
							label={descriptionLabel}
							invalid={false}
						>
							<Textarea
								id={`${id}-description`}
								className={RESTING_TEXTAREA}
								autoFocus={descriptionAdded}
								rows={2}
								value={field.state.value}
								placeholder={NO_PLACEHOLDER}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</FloatingField>
					)}
				</form.Field>
			) : (
				<button
					type="button"
					className="-mt-0.5 flex w-fit items-center gap-1.5 text-sm text-foreground-secondary transition-colors hover:text-foreground"
					onClick={() => {
						setDescriptionAdded(true);
						setDescriptionOpen(true);
					}}
				>
					<PlusIcon className="size-3.5" />
					{t`Add description`}
				</button>
			)}
			{!projectFirst && where}
		</>
	);
}

export function NewNetworkFieldsProblem({ children }: { children: string }) {
	return (
		<p
			role="alert"
			className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
		>
			{children}
		</p>
	);
}

export function NewNetworkFieldsInfo({ children }: { children: string }) {
	return (
		<p className="flex items-start gap-2 text-foreground-secondary">
			<InfoIcon className="mt-0.5 size-4 shrink-0" />
			{children}
		</p>
	);
}
