import type { Meta, StoryObj } from "@storybook/react-vite";
import { ThemeProvider } from "./theme-provider";
import { ThemeToggle } from "./theme-toggle";

const meta = {
	component: ThemeToggle,
	tags: ["draft"],
	decorators: [
		(Story, { globals }) => {
			localStorage.setItem("theme", globals.theme ?? "light");
			return (
				<ThemeProvider>
					<Story />
				</ThemeProvider>
			);
		},
	],
} satisfies Meta<typeof ThemeToggle>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
