import type { Preview } from "@storybook/react-vite";
import "../src/ui-toolkit/styles.css";

const preview: Preview = {
	globalTypes: {
		theme: {
			description: "Light or dark",
			toolbar: {
				title: "Theme",
				icon: "mirror",
				items: ["light", "dark"],
				dynamicTitle: true,
			},
		},
	},
	initialGlobals: { theme: "light" },
	decorators: [
		(Story, { globals }) => {
			document.documentElement.classList.toggle(
				"dark",
				globals.theme === "dark",
			);
			return <Story />;
		},
	],
	parameters: {
		a11y: { test: "error" },
	},
};

export default preview;
