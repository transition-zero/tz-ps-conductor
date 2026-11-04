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

export function formatDate(
	iso: string,
	zone: "local" | "utc" = "local",
): string {
	const date = new Date(iso);
	if (zone === "utc") {
		return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
	}
	return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}
