import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
	composeStories,
	type Meta,
	type StoryObj,
} from "@storybook/react-vite";
import { expect, test } from "vitest";

const STATUSES = ["draft", "review", "stable"];

// It renders nothing of its own; the theme toggle's story renders it.
const NO_STORY = ["theme-provider"];

const folders = ["components", "chart"].map((folder) =>
	join(import.meta.dirname, folder),
);

const storyFiles = import.meta.glob<
	{ default: Meta } & Record<string, StoryObj>
>("./**/*.stories.tsx", { eager: true });

test("every component file has a story file beside it", () => {
	// Arrange
	const names = folders.flatMap((folder) =>
		readdirSync(folder)
			.filter((file) => /^[\w-]+\.tsx$/.test(file))
			.map((file) => file.replace(/\.tsx$/, ""))
			.filter((name) => !NO_STORY.includes(name))
			.map((name) => join(folder, name)),
	);

	// Act
	const missing = names.filter((name) => !existsSync(`${name}.stories.tsx`));

	// Assert
	expect(names.length).toBeGreaterThan(0);
	expect(missing).toEqual([]);
});

test.each(
	Object.entries(storyFiles).flatMap(([file, module]) =>
		Object.values(composeStories(module)).map(
			(story) => [`${file} ${story.storyName}`, story.tags] as const,
		),
	),
)("%s carries exactly one status tag", (_story, tags) => {
	// Act
	const statuses = tags.filter((tag) => STATUSES.includes(tag));

	// Assert
	expect(statuses).toHaveLength(1);
});
