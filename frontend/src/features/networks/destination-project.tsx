import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import {
	getListProjectsQueryKey,
	getListProjectsQueryOptions,
	useCreateProject,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { toast } from "sonner";
import { withFieldGroup } from "#/features/forms/app-form";
import { MessageInput } from "#/features/forms/field-message";
import {
	nameRefusal,
	nextNewName,
	projectNameProblem,
} from "#/features/forms/names";
import { mapProblem, type ProblemMapping } from "#/features/forms/problem";
import { shownError } from "#/features/forms/refusal";
import { track } from "#/features/product-tips/track";
import {
	allProjectNames,
	FIRST_PROJECTS_PAGE,
} from "#/features/projects/project-pages";
import { isReservedProject } from "#/features/projects/reserved-project";
import { Field, FieldLabel } from "#/ui/components/field";
import { ProjectField } from "./project-field";

/** The project a dialog puts a network in; undefined while it holds New project. */
export function useDestinationProject(
	start: string | undefined,
	readNewName: () => string,
	show: (mapping: ProblemMapping<"projectName">) => void,
) {
	const queryClient = useQueryClient();
	const createProject = useCreateProject();
	const [project, setProject] = useState(start);
	const firstProjects = useQuery(
		getListProjectsQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const projectNames = useQueries(allProjectNames(firstProjects.data));

	const ensure = async (): Promise<string | undefined> => {
		if (project !== undefined) {
			return project;
		}
		let created: Project;
		try {
			created = await createProject.mutateAsync({
				data: { name: readNewName().trim() },
			});
		} catch (error) {
			const { fields, form } = mapProblem(error, ["name"]);
			show({ fields: { projectName: fields.name }, form });
			return undefined;
		}
		track("project_created");
		// Kept if the next step fails, so a retry adds to it, not a second project.
		setProject(created.name);
		await queryClient.invalidateQueries({
			queryKey: getListProjectsQueryKey(),
		});
		toast.success(`Created ${created.name}.`);
		return created.name;
	};

	return {
		project,
		setProject: setProject as Dispatch<SetStateAction<string | undefined>>,
		projectNames,
		projectSuggestion: nextNewName("New project", projectNames),
		ensure,
	};
}

export const DestinationFields = withFieldGroup({
	defaultValues: { projectName: "" },
	props: {
		idPrefix: "destination",
		project: undefined as string | undefined,
		projectNames: [] as string[],
		suggestion: "",
		disabled: false,
		projectRefusal: undefined as string | undefined,
		nameRefusal: undefined as string | undefined,
		onChoose: (_project: string | undefined) => {},
		onEditName: () => {},
	},
	render: function DestinationFieldsRender({
		group,
		idPrefix,
		project,
		projectNames,
		suggestion,
		disabled,
		projectRefusal,
		nameRefusal: refused,
		onChoose,
		onEditName,
	}) {
		useEffect(() => {
			if (!group.getFieldMeta("projectName")?.isDirty) {
				group.setFieldValue("projectName", suggestion, {
					dontUpdateMeta: true,
				});
			}
		}, [group, suggestion]);

		return (
			<div className="grid grid-cols-2 gap-4">
				<ProjectField
					id={`${idPrefix}-project`}
					label="Project"
					project={project}
					disabled={disabled}
					error={projectRefusal}
					warning={
						project !== undefined && isReservedProject(project)
							? "The network will not be in a project."
							: undefined
					}
					onChange={onChoose}
					onCreate={() => onChoose(undefined)}
				/>
				{project === undefined && (
					<group.Field
						name="projectName"
						validators={{
							onChange: ({ value }) =>
								nameRefusal(value, projectNames, "project", projectNameProblem),
						}}
					>
						{(field) => {
							const message = shownError(refused, field.state.meta);
							return (
								<Field data-invalid={message !== undefined}>
									<FieldLabel htmlFor={`${idPrefix}-project-name`}>
										Project name
									</FieldLabel>
									<MessageInput
										id={`${idPrefix}-project-name`}
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => {
											onEditName();
											field.handleChange(event.target.value);
										}}
										error={message}
									/>
								</Field>
							);
						}}
					</group.Field>
				)}
			</div>
		);
	},
});
