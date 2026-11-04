// Not shadcn CLI output: hand-written under the rule in src/ui-toolkit/CLAUDE.md.
import { MoonIcon, SunIcon } from "lucide-react";
import { Button } from "./button";
import { useTheme } from "./theme-provider";

function ThemeToggle() {
	const { resolvedTheme, setTheme } = useTheme();
	const next = resolvedTheme === "dark" ? "light" : "dark";

	return (
		<Button
			variant="ghost"
			size="sm"
			aria-label={`Switch to ${next} theme`}
			onClick={() => setTheme(next)}
		>
			{resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
		</Button>
	);
}

export { ThemeToggle };
