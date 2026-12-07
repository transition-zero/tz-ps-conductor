import { expect, test } from "vitest";
import { useRenameNetwork } from "@/features/networks/use-rename-network";

const nameBeingSaved = (project: string, from: string) =>
	useRenameNetwork
		.getState()
		.saves.find((save) => save.project === project && save.from === from)?.to;

test("a rename of each network keeps its own name while both save", () => {
	// Arrange
	const { beginSave, endSave } = useRenameNetwork.getState();
	const slow = { project: "gb", from: "zonal", to: "zonal-2030" };
	const next = { project: "gb", from: "solved", to: "solved-2030" };
	beginSave(slow);
	beginSave(next);

	// Act
	endSave(slow);

	// Assert
	expect(nameBeingSaved("gb", "zonal")).toBeUndefined();
	expect(nameBeingSaved("gb", "solved")).toBe("solved-2030");
});

test("a rename that ends clears the name it saved", () => {
	// Arrange
	const { beginSave, endSave } = useRenameNetwork.getState();
	const save = { project: "gb", from: "zonal", to: "zonal-2030" };
	beginSave(save);

	// Act
	endSave(save);

	// Assert
	expect(useRenameNetwork.getState().saves).toEqual([]);
});
