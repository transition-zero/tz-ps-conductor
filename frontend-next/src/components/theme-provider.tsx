import { createContext, useContext, useEffect, useState } from "react";

export type Theme = "dark" | "light" | "system";

type ThemeProviderState = {
	theme: Theme;
	setTheme: (theme: Theme) => void;
};

// index.html repeats this key and the "system" default to set the class before paint.
const STORAGE_KEY = "vite-ui-theme";

const ThemeProviderContext = createContext<ThemeProviderState | undefined>(
	undefined,
);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
	const [theme, setTheme] = useState<Theme>(() => {
		try {
			const stored = localStorage.getItem(STORAGE_KEY);
			return stored === "dark" || stored === "light" || stored === "system"
				? stored
				: "system";
		} catch {
			return "system";
		}
	});

	useEffect(() => {
		const root = window.document.documentElement;
		const query = window.matchMedia("(prefers-color-scheme: dark)");
		const apply = () => {
			const dark = theme === "dark" || (theme === "system" && query.matches);
			root.classList.remove("light", "dark");
			root.classList.add(dark ? "dark" : "light");
		};

		apply();
		if (theme !== "system") return;
		query.addEventListener("change", apply);
		return () => query.removeEventListener("change", apply);
	}, [theme]);

	const value = {
		theme,
		setTheme: (theme: Theme) => {
			try {
				localStorage.setItem(STORAGE_KEY, theme);
			} catch {}
			setTheme(theme);
		},
	};

	return (
		<ThemeProviderContext.Provider value={value}>
			{children}
		</ThemeProviderContext.Provider>
	);
}

export const useTheme = () => {
	const context = useContext(ThemeProviderContext);

	if (context === undefined)
		throw new Error("useTheme must be used within a ThemeProvider");

	return context;
};
