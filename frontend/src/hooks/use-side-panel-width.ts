import { create } from "zustand";
import { persist } from "zustand/middleware";

// Each side panel's width in pixels, by panel; none until it is resized.
export const useSidePanelWidths = create<Record<string, number | undefined>>()(
	persist(() => ({}), { name: "conductor:side-panel-width" }),
);
