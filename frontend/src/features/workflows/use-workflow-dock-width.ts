import { create } from "zustand";
import { persist } from "zustand/middleware";

export const useWorkflowDockWidth = create<{ width?: number }>()(
	persist(() => ({}), { name: "conductor:workflow-dock-width" }),
);
