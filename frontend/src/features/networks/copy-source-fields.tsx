import { useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { withFieldGroup } from "#/features/forms/app-form";
import { FieldControl } from "#/features/forms/field-message";
import { shownError } from "#/features/forms/refusal";
import { getListNetworksQueryOptions } from "#/sdk/generated/networks/networks";
import { Field, FieldLabel } from "#/ui/components/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import {
	type CopySource,
	useSourceVersions,
	VersionSelect,
} from "./copy-network";
import { ProjectField } from "./project-field";

export interface CopySourceValues extends CopySource {
	versionId: string;
}

export const EMPTY_SOURCE: CopySourceValues = {
	project: "",
	name: "",
	versionId: "",
};

export const CopySourceFields = withFieldGroup({
	defaultValues: EMPTY_SOURCE,
	props: {
		disabled: false,
		versionRefusal: undefined as string | undefined,
		onEdit: () => {},
	},
	render: function CopySourceFieldsRender({
		group,
		disabled,
		versionRefusal,
		onEdit,
	}) {
		const project = useStore(group.store, (state) => state.values.project);
		const name = useStore(group.store, (state) => state.values.name);
		const listed = useQuery(
			getListNetworksQueryOptions(project, {
				query: { enabled: project !== "" },
			}),
		);
		const networks = listed.data?.items.map((network) => network.name) ?? [];
		const { current, items } = useSourceVersions({ project, name });

		useEffect(() => {
			if (current !== "" && !group.getFieldMeta("versionId")?.isDirty) {
				group.setFieldValue("versionId", current, { dontUpdateMeta: true });
			}
		}, [group, current]);

		return (
			<>
				<div className="grid grid-cols-2 gap-4">
					<group.Field name="project">
						{(field) => (
							<ProjectField
								id="copy-source-project"
								label="From project"
								project={field.state.value}
								disabled={disabled}
								onChange={(picked) => {
									onEdit();
									field.handleChange(picked);
									group.setFieldValue("name", "", { dontUpdateMeta: true });
									group.setFieldValue("versionId", "", {
										dontUpdateMeta: true,
									});
								}}
							/>
						)}
					</group.Field>
					<group.Field
						name="name"
						validators={{
							onChange: ({ value }) =>
								value === "" ? "Choose a network" : undefined,
						}}
					>
						{(field) => {
							const message = shownError(undefined, field.state.meta);
							return (
								<Field data-invalid={message !== undefined}>
									<FieldLabel htmlFor="copy-source-name">
										From network
									</FieldLabel>
									<Select
										value={field.state.value === "" ? null : field.state.value}
										onValueChange={(next) => {
											onEdit();
											field.handleChange(next ?? "");
											group.setFieldValue("versionId", "", {
												dontUpdateMeta: true,
											});
										}}
										items={networks.map((held) => ({
											value: held,
											label: held,
										}))}
										disabled={disabled}
									>
										<FieldControl error={message}>
											<SelectTrigger
												id="copy-source-name"
												className="w-full"
												onBlur={field.handleBlur}
											>
												<SelectValue placeholder="Select a network" />
											</SelectTrigger>
										</FieldControl>
										<SelectContent>
											{networks.map((held) => (
												<SelectItem key={held} value={held}>
													{held}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</Field>
							);
						}}
					</group.Field>
				</div>
				<group.Field name="versionId">
					{(field) => (
						<VersionSelect
							id="copy-source-version"
							value={field.state.value}
							items={items}
							error={versionRefusal}
							onChange={(next) => {
								onEdit();
								field.handleChange(next);
							}}
						/>
					)}
				</group.Field>
			</>
		);
	},
});
