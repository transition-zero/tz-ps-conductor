import { expect, test } from "vitest";
import {
	useNameBeingSaved,
	useRenameNetwork,
} from "@/features/networks/use-rename-network";
import { act, renderHook } from "@/test/render";

test("a rename of each network keeps its own name while both save", () => {
	// Arrange
	const slow = { project: "gb", from: "zonal", to: "zonal-2030" };
	const next = { project: "gb", from: "solved", to: "solved-2030" };
	const zonal = renderHook(() => useNameBeingSaved("gb", "zonal"));
	const solved = renderHook(() => useNameBeingSaved("gb", "solved"));
	const { beginSave, endSave } = useRenameNetwork.getState();
	act(() => {
		beginSave(slow);
		beginSave(next);
	});

	// Act
	act(() => endSave(slow));

	// Assert
	expect(zonal.result.current).toBeUndefined();
	expect(solved.result.current).toBe("solved-2030");
});

test("a network no rename saves has no name being saved", () => {
	// Arrange
	const save = { project: "gb", from: "zonal", to: "zonal-2030" };
	const { result } = renderHook(() => useNameBeingSaved("gb", "zonal"));
	const { beginSave, endSave } = useRenameNetwork.getState();
	act(() => beginSave(save));
	expect(result.current).toBe("zonal-2030");

	// Act
	act(() => endSave(save));

	// Assert
	expect(result.current).toBeUndefined();
});
