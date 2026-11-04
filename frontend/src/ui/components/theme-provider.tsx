// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. The
// light/dark/system choice, kept in localStorage under the key `index.html` reads before
// first paint, and applied as a class on <html>.
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";

export type Theme = "light" | "dark" | "system";

const STORAGE_KEY = "theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

interface ThemeContext {
	theme: Theme;
	resolvedTheme: "light" | "dark";
	setTheme: (theme: Theme) => void;
}

const Context = createContext<ThemeContext | null>(null);

export function useTheme() {
	const context = useContext(Context);
	if (!context) {
		throw new Error("useTheme must be used inside ThemeProvider");
	}
	return context;
}

function isTheme(value: unknown): value is Theme {
	return value === "light" || value === "dark" || value === "system";
}

function readStoredTheme(): Theme {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return isTheme(stored) ? stored : "system";
	} catch {
		return "system";
	}
}

// Without this a theme change animates every element that has a colour transition.
function withoutTransitions(change: () => void) {
	const style = document.createElement("style");
	style.textContent = "*,*::before,*::after{transition:none!important}";
	document.head.appendChild(style);
	change();
	// Reading a computed style flushes the change while the rule is still in place.
	window.getComputedStyle(document.body);
	setTimeout(() => style.remove(), 1);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
	const [theme, setThemeState] = useState<Theme>(readStoredTheme);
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

	useEffect(() => {
		const onStorage = (event: StorageEvent) => {
			if (event.key === STORAGE_KEY) {
				setThemeState(isTheme(event.newValue) ? event.newValue : "system");
			}
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, []);

	const resolvedTheme =
		theme === "system" ? (systemDark ? "dark" : "light") : theme;

	useEffect(() => {
		withoutTransitions(() => {
			const root = document.documentElement;
			root.classList.remove("light", "dark");
			root.classList.add(resolvedTheme);
			root.style.colorScheme = resolvedTheme;
		});
	}, [resolvedTheme]);

	const setTheme = useCallback((next: Theme) => {
		setThemeState(next);
		try {
			localStorage.setItem(STORAGE_KEY, next);
		} catch {}
	}, []);

	const value = useMemo(
		() => ({ theme, resolvedTheme, setTheme }),
		[theme, resolvedTheme, setTheme],
	);

	return <Context.Provider value={value}>{children}</Context.Provider>;
}
