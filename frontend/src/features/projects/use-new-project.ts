import { create } from "zustand";

export const useNewProject = create<{ open: boolean }>(() => ({ open: false }));
