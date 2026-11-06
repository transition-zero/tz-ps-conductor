import { i18n } from "@lingui/core";
import { messages } from "./locales/en-GB/messages.po";

const sourceLocale = "en-GB";

function savedLocale() {
	try {
		return localStorage.getItem("locale");
	} catch {
		return null;
	}
}

function language(locale: string) {
	return locale.split("-")[0]?.toLowerCase();
}

export function detectLocale(supported: readonly string[]): string {
	const saved = savedLocale();
	if (saved !== null && supported.includes(saved)) {
		return saved;
	}
	for (const preferred of navigator.languages) {
		const match =
			supported.find((locale) => locale === preferred) ??
			supported.find((locale) => language(locale) === language(preferred));
		if (match !== undefined) {
			return match;
		}
	}
	return sourceLocale;
}

i18n.loadAndActivate({ locale: detectLocale([sourceLocale]), messages });

export { i18n };
