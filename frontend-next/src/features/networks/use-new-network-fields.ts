import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useState } from "react";
import { nameInUse, nameRefusal, nextNewName } from "@/features/forms/names";
import { useNetworkDestination } from "@/features/networks/use-network-destination";

export type NewNetworkFieldsState = ReturnType<typeof useNewNetworkFields>;

/** Shared by every tab of the New network dialog, so switching tabs keeps what was
 * typed. */
export function useNewNetworkFields(initialProject?: string) {
	const { t } = useLingui();
	const destination = useNetworkDestination(initialProject);
	const form = useForm({ defaultValues: { name: "", description: "" } });
	const [descriptionOpen, setDescriptionOpen] = useState(false);
	const [taken, setTaken] = useState<{ project: string; name: string }>();
	const name = useStore(form.store, (state) => state.values.name);

	const { networkNames } = destination;
	const nameTaken = t`A network of that name is already in this project.`;
	const nameError =
		nameRefusal(name, networkNames, nameTaken) ??
		(taken?.project === destination.values.project && taken.name === name.trim()
			? nameTaken
			: undefined);
	const ready =
		destination.ready && name.trim() !== "" && nameError === undefined;
	// A refused name counts as edited, so a refreshed listing does not move the
	// suggestion past it and hide the refusal. A name or project changed since the
	// submit stays, and false tells the caller to show the refusal itself.
	const refuseName = (refused: { project: string; name: string }) => {
		setTaken(refused);
		if (
			form.state.values.name.trim() !== refused.name ||
			destination.form.state.values.project !== refused.project
		)
			return false;
		form.setFieldValue("name", form.state.values.name);
		return true;
	};
	const freeName = (base: string) =>
		nameInUse(base, networkNames) === undefined
			? base
			: nextNewName(base, networkNames);

	return {
		form,
		destination,
		descriptionOpen,
		setDescriptionOpen,
		nameError,
		ready,
		setTaken,
		refuseName,
		freeName,
	};
}
