import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-composer/sdk/client";
import { getListNetworksQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { useCreateProject } from "@tz-ps-composer/sdk/generated/projects/projects";
import { getListFrameworksQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { useEffect, useState } from "react";
import {
	nameRefusal,
	nextNewName,
	projectNameProblem,
} from "@/features/forms/names";
import { NEW_PROJECT } from "@/features/networks/constants";
import { UNASSIGNED } from "@/features/projects/constants";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { allProjectsQueryOptions } from "@/features/projects/utils";
import { problemOf } from "@/lib/errors";

export type NetworkDestination = ReturnType<typeof useNetworkDestination>;

/** The project, its name when new, and the framework a new network goes into; each
 * follows its default until the user changes it. */
export function useNetworkDestination(initialProject?: string) {
	const { t } = useLingui();
	const refreshLists = useRefreshLists();
	const createProject = useCreateProject();
	const [takenProject, setTakenProject] = useState<string>();

	const projects = useQuery(allProjectsQueryOptions());
	const frameworks = useQuery(getListFrameworksQueryOptions());

	const projectNames = projects.data?.items.map((item) => item.name) ?? [];
	const owned = projectNames.filter((name) => name !== UNASSIGNED);
	const frameworkNames = frameworks.data?.items.map((item) => item.name) ?? [];
	const defaultProject = initialProject ?? owned[0] ?? NEW_PROJECT;
	const defaultFramework: string =
		frameworkNames.find((name) => name.toLowerCase() === "pypsa") ??
		(frameworkNames.length === 1 ? (frameworkNames[0] ?? "") : "");

	const form = useForm({
		defaultValues: { project: "", projectName: "", framework: "" },
	});
	const values = useStore(form.store, (state) => state.values);

	const isNewProject = values.project === NEW_PROJECT;
	const networks = useQuery({
		...getListNetworksQueryOptions(values.project),
		enabled: values.project !== "" && !isNewProject,
	});
	const networksSettled =
		values.project !== "" &&
		(isNewProject || networks.isSuccess || networks.isError);
	const networkNames = networks.data?.items.map((item) => item.name) ?? [];
	const projectNameSuggestion = nextNewName(t`Project`, projectNames);

	useEffect(() => {
		if (projects.data && !form.getFieldMeta("project")?.isDirty)
			form.setFieldValue("project", defaultProject, { dontUpdateMeta: true });
	}, [form, projects.data, defaultProject]);
	useEffect(() => {
		if (frameworks.data && !form.getFieldMeta("framework")?.isDirty)
			form.setFieldValue("framework", defaultFramework, {
				dontUpdateMeta: true,
			});
	}, [form, frameworks.data, defaultFramework]);
	useEffect(() => {
		if (projects.isSuccess && !form.getFieldMeta("projectName")?.isDirty)
			form.setFieldValue("projectName", projectNameSuggestion, {
				dontUpdateMeta: true,
			});
	}, [form, projects.isSuccess, projectNameSuggestion]);

	const projectTaken = t`A project of that name already exists.`;
	const projectNameError = isNewProject
		? (nameRefusal(
				values.projectName,
				projectNames,
				projectTaken,
				projectNameProblem,
			) ??
			(takenProject !== undefined && takenProject === values.projectName.trim()
				? projectTaken
				: undefined))
		: undefined;
	const loadError = projects.error ?? frameworks.error;
	const loadProblem = loadError
		? (problemOf(loadError)?.detail ??
			t`Could not load what this needs. Try again.`)
		: undefined;

	const choices =
		values.project === "" || isNewProject || owned.includes(values.project)
			? owned
			: [values.project, ...owned];
	const ready =
		projects.isSuccess &&
		frameworks.isSuccess &&
		networksSettled &&
		values.framework !== "" &&
		(!isNewProject ||
			(values.projectName.trim() !== "" && projectNameError === undefined));

	/** Creates a chosen New project and keeps it chosen, so a retry after the network
	 * fails adds to it. Undefined when it could not, after `onProblem` or the field's
	 * own message says why. */
	const ensureProject = async (
		onProblem: (detail: string) => void,
	): Promise<string | undefined> => {
		setTakenProject(undefined);
		if (form.state.values.project !== NEW_PROJECT)
			return form.state.values.project;
		const projectName = form.state.values.projectName.trim();
		try {
			const made = await createProject.mutateAsync({
				data: { name: projectName },
			});
			form.setFieldValue("project", made.name);
			void refreshLists();
			return made.name;
		} catch (error) {
			if (error instanceof ApiError && error.status === 409)
				setTakenProject(projectName);
			else
				onProblem(
					problemOf(error)?.detail ??
						t`Could not create the project. Try again.`,
				);
			return undefined;
		}
	};

	return {
		form,
		values,
		isNewProject,
		choices,
		frameworkNames,
		networkNames,
		networksSettled,
		projectsPending: projects.isPending,
		frameworksPending: frameworks.isPending,
		projectNameError,
		loadProblem,
		ready,
		ensureProject,
	};
}
