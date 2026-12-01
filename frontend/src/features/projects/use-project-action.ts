import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import { create } from "zustand";

export const useProjectAction = create<{
	action: "rename" | "delete" | null;
	project: Project | null;
	onDeleted?: () => Promise<void>;
}>(() => ({ action: null, project: null }));
