// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md as
// a light/dark switch on next-themes. `shadcn add` never touches it.
import { CircleHalfIcon } from "@phosphor-icons/react";
import { useTheme } from "next-themes";
import { Button } from "./button";

export function ThemeToggle() {
	const { resolvedTheme, setTheme } = useTheme();
	const next = resolvedTheme === "dark" ? "light" : "dark";

	return (
		<Button
			variant="ghost"
			size="icon"
			aria-label={`Switch to ${next} theme`}
			onClick={() => setTheme(next)}
		>
			<CircleHalfIcon />
		</Button>
	);
}
