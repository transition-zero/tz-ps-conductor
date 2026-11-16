import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import { UNASSIGNED } from "@/features/projects/constants";

export const isShownProject = (project: Project) =>
	project.name !== UNASSIGNED || project.network_count > 0;
