import { create } from "zustand";
import type { ChartWindow, Resolution } from "@/components/chart";
import type { Network as DrawnNetwork } from "@/features/map/network";

export type MapBounds = [[number, number], [number, number]];

/** What a map card shows now, for a card that follows it. */
export interface LinkedMapFrame {
	network: DrawnNetwork | null;
	/** The map's view as [[west, south], [east, north]]; null until it first settles. */
	bounds: MapBounds | null;
	window: ChartWindow | null;
	resolution: Resolution;
	/** Whether the map plays over time; a still map shows one mean over its window. */
	plays: boolean;
	/** The step its scrubber sits on, an index into `starts`. */
	step: number;
	/** The first snapshot of each step the map plays. */
	starts: readonly number[];
}

interface LinkedMaps {
	frames: Record<string, LinkedMapFrame>;
	publish: (id: string, frame: Partial<LinkedMapFrame>) => void;
	drop: (id: string) => void;
}

const EMPTY: LinkedMapFrame = {
	network: null,
	bounds: null,
	window: null,
	resolution: "as-modelled",
	plays: false,
	step: 0,
	starts: [],
};

/** Keyed by the map card's id, which is unique across every dashboard. */
export const useLinkedMaps = create<LinkedMaps>()((set) => ({
	frames: {},
	publish: (id, frame) =>
		set((held) => ({
			frames: {
				...held.frames,
				[id]: { ...(held.frames[id] ?? EMPTY), ...frame },
			},
		})),
	drop: (id) =>
		set((held) => {
			const { [id]: _, ...rest } = held.frames;
			return { frames: rest };
		}),
}));

export const useLinkedMap = (id: string | null) =>
	useLinkedMaps((state) => (id === null ? undefined : state.frames[id]));
