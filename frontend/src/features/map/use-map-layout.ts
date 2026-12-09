import { create } from "zustand";
import { persist } from "zustand/middleware";
import { TABLE_PX } from "@/features/map/constants";

type MapLayout = { split: boolean; height: number };

export const useMapLayout = create<MapLayout>()(
	persist((): MapLayout => ({ split: false, height: TABLE_PX.default }), {
		name: "conductor:map-layout",
	}),
);
