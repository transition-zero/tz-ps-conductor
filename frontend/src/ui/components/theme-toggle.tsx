// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. A light/dark
// switch. `shadcn add` never touches it.
import { CircleHalfIcon } from "@phosphor-icons/react";
import { Button } from "./button";
import { useTheme } from "./theme-provider";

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
