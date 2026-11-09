import { useLingui } from "@lingui/react/macro";
import { MoonIcon, SunIcon } from "lucide-react";
import { Button } from "./button";
import { useTheme } from "./theme-provider";

function ThemeToggle() {
	const { t } = useLingui();
	const { resolvedTheme, setTheme } = useTheme();
	const next = resolvedTheme === "dark" ? "light" : "dark";

	return (
		<Button
			variant="ghost"
			size="sm"
			aria-label={
				next === "dark" ? t`Switch to dark theme` : t`Switch to light theme`
			}
			onClick={() => setTheme(next)}
		>
			{resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
		</Button>
	);
}

export { ThemeToggle };
