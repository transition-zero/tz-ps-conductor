// Not shadcn CLI output: hand-written under the rule in src/ui-toolkit/CLAUDE.md. The
// light, dark or system choice, kept in localStorage under "theme" and applied as the
// `dark` class on <html>, which the app's index.html also reads before first paint.
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";

type Theme = "light" | "dark" | "system";

const STORAGE_KEY = "theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

interface ThemeContext {
	theme: Theme;
	resolvedTheme: "light" | "dark";
	setTheme: (theme: Theme) => void;
}

const Context = createContext<ThemeContext | null>(null);

function useTheme() {
	const context = useContext(Context);
	if (!context) {
		throw new Error("useTheme must be used inside ThemeProvider");
	}
	return context;
}

function isTheme(value: unknown): value is Theme {
	return value === "light" || value === "dark" || value === "system";
}

function readTheme(): Theme {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return isTheme(stored) ? stored : "system";
	} catch {
		return "system";
	}
}

function ThemeProvider({ children }: { children: ReactNode }) {
	const [theme, setThemeState] = useState(readTheme);
	const [systemDark, setSystemDark] = useState(
		() => window.matchMedia(DARK_QUERY).matches,
	);

	useEffect(() => {
		const query = window.matchMedia(DARK_QUERY);
		const onChange = (event: { matches: boolean }) =>
			setSystemDark(event.matches);
		query.addEventListener("change", onChange);
		return () => query.removeEventListener("change", onChange);
	}, []);

	const resolvedTheme =
		theme === "system" ? (systemDark ? "dark" : "light") : theme;

	useEffect(() => {
		document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
		document.documentElement.style.colorScheme = resolvedTheme;
	}, [resolvedTheme]);

	const value = useMemo<ThemeContext>(
		() => ({
			theme,
			resolvedTheme,
			setTheme: (next) => {
				setThemeState(next);
				try {
					localStorage.setItem(STORAGE_KEY, next);
				} catch {}
			},
		}),
		[theme, resolvedTheme],
	);

	return <Context.Provider value={value}>{children}</Context.Provider>;
}

export { type Theme, ThemeProvider, useTheme };
