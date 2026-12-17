import { expect, test } from "@playwright/test";
import type { SaveResult } from "../src/settings-window/bridge.ts";
import { StagedTips } from "../src/settings-window/staged-tips.ts";

function staged() {
	const heard: string[] = [];
	const tips = new StagedTips({
		choose: (on: boolean) => heard.push(`choose ${on}`),
		stageForLaunch: (on: boolean) => heard.push(`stage ${on}`),
		dropStagedForLaunch: () => heard.push("drop"),
	});
	return { tips, heard };
}

const applied = { outcome: "applied" } as SaveResult;
const invalid = { outcome: "invalid", errors: {} } as SaveResult;

test("keeps the choice once the save applies", async () => {
	// Arrange
	const { tips, heard } = staged();

	// Act
	tips.stage(false);
	const result = await tips.settle(Promise.resolve(applied));

	// Assert
	expect(result).toBe(applied);
	expect(heard).toEqual(["stage false", "choose false"]);
});

test("drops the choice when the save does not restart", async () => {
	// Arrange
	const { tips, heard } = staged();

	// Act
	tips.stage(false);
	await tips.settle(Promise.resolve(invalid));

	// Assert
	expect(heard).toEqual(["stage false", "drop"]);
});

test("drops the choice when the save throws, and throws on", async () => {
	// Arrange
	const { tips, heard } = staged();
	const refused = new Error("the server would not stop");

	// Act
	tips.stage(false);
	const settling = tips.settle(Promise.reject(refused));

	// Assert
	await expect(settling).rejects.toBe(refused);
	expect(heard).toEqual(["stage false", "drop"]);
});

test("a save that throws leaves a choice it did not stage", async () => {
	// Arrange
	const { tips, heard } = staged();

	// Act
	const settling = tips.settle(Promise.reject(new Error("no")));

	// Assert
	await expect(settling).rejects.toThrow("no");
	expect(heard).toEqual([]);
});

test("one staged choice reaches one save, so a later save keeps nothing", async () => {
	// Arrange
	const { tips, heard } = staged();

	// Act
	tips.stage(true);
	await tips.settle(Promise.resolve(applied));
	await tips.settle(Promise.resolve(applied));

	// Assert
	expect(heard).toEqual(["stage true", "choose true"]);
});
