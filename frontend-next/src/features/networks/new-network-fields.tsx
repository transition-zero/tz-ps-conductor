import { useLingui } from "@lingui/react/macro";
import { useStore } from "@tanstack/react-form";
import { useEffect, useId, useRef, useState } from "react";
import { NetworkDestinationFields } from "@/features/networks/network-destination-fields";
import type { NewNetworkFieldsState } from "@/features/networks/use-new-network-fields";
import { Button } from "@/ui/button";
import { FieldError } from "@/ui/field";
import { InfoIcon, PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Textarea } from "@/ui/textarea";

/** While its tab is active and the name is untouched, the name follows `suggestion`. */
export function NewNetworkFields({
	fields,
	active,
	suggestion,
	autoFocus,
	framework = true,
}: {
	fields: NewNetworkFieldsState;
	active: boolean;
	suggestion?: string;
	autoFocus?: boolean;
	framework?: boolean;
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

	return (
		<>
			<form.Field name="name">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor={`${id}-name`}>{t`Name`}</Label>
						<Input
							id={`${id}-name`}
							ref={nameInput}
							required
							autoFocus={autoFocus}
							value={field.state.value}
							aria-invalid={nameError !== undefined}
							aria-describedby={nameError ? `${id}-name-error` : undefined}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.target.value)}
						/>
						{nameError !== undefined && (
							<FieldError id={`${id}-name-error`} className="text-xs">
								{nameError}
							</FieldError>
						)}
						{!descriptionOpen && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="w-fit text-foreground-secondary"
								onClick={() => {
									setDescriptionAdded(true);
									setDescriptionOpen(true);
								}}
							>
								<PlusIcon />
								{t`Add description`}
							</Button>
						)}
					</div>
				)}
			</form.Field>
			{descriptionOpen && (
				<form.Field name="description">
					{(field) => (
						<div className="grid gap-1.5">
							<Label htmlFor={`${id}-description`}>
								{t`Description`}{" "}
								<span className="font-normal text-foreground-secondary">
									{t`(optional)`}
								</span>
							</Label>
							<Textarea
								id={`${id}-description`}
								autoFocus={descriptionAdded}
								rows={3}
								value={field.state.value}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</div>
					)}
				</form.Field>
			)}
			<NetworkDestinationFields
				destination={destination}
				framework={framework}
			/>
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
