// Intl's en-GB short month for September is "Sept"; the copy rule wants three letters.
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/**
 * Formats a date string as `d MMM yyyy` in the local time zone, using English
 * three-letter months. An unparseable date returns "NaN undefined NaN".
 */
export function formatDate(iso: string): string {
	const date = new Date(iso);
	return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}
