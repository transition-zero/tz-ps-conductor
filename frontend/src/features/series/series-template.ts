import { track } from "@/features/product-tips/track";
import { saveFile } from "@/lib/save-file";
import { seriesHeader, writeSeriesCsv } from "./csv";

export function saveSeriesTemplate(
	component: string,
	attribute: string,
	unit: string | null,
	timesteps: readonly string[],
) {
	saveFile(
		`${component}-${attribute}-template.csv`,
		new Blob([writeSeriesCsv(seriesHeader(attribute, unit), timesteps)], {
			type: "text/csv",
		}),
	);
	track("series_template_downloaded");
}
