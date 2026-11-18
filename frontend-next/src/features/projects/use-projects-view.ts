import { create } from "zustand";
import { persist } from "zustand/middleware";

type ProjectsView = { view: "cards" | "table" };

export const useProjectsView = create<ProjectsView>()(
	persist((): ProjectsView => ({ view: "cards" }), {
		name: "conductor:projects-view",
	}),
);
