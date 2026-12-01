import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import {
	ChartExport,
	type ChartProps,
	type ChartStore,
	chartPng,
} from "@/components/chart";
import { track } from "@/features/product-tips/track";
import { exportName } from "@/features/visualisation/utils";
import { problemOf } from "@/lib/errors";
import { saveFile } from "@/lib/save-file";
import { toast } from "@/ui/toast";

export type ExportFormat = "png" | "svg" | "csv";

export interface ChartExportSource {
	network: string;
	title: string;
	subtitle: string[];
	/** The card's lines on what the chart leaves out. */
	notes: string[];
	csv: () => Promise<string>;
	/** Left out while the card draws no chart. */
	chart?: ChartProps;
	store: ChartStore;
}

export function useChartExport(source: ChartExportSource): {
	busy: boolean;
	run: (format: ExportFormat) => void;
	frame: ReactNode;
} {
	const { t } = useLingui();
	const [busy, setBusy] = useState(false);
	const [drawing, setDrawing] = useState<{
		chart: ChartProps;
		subtitle: string[];
		notes: string[];
		state: ReturnType<ChartStore["getState"]>;
		resolve: (svg: string) => void;
		reject: (error: unknown) => void;
	}>();

	const draw = () =>
		new Promise<string>((resolve, reject) => {
			if (!source.chart) throw new Error("No chart is drawn.");
			setDrawing({
				chart: source.chart,
				subtitle: source.subtitle,
				notes: source.notes,
				state: source.store.getState(),
				resolve,
				reject,
			});
		});

	const run = async (format: ExportFormat) => {
		setBusy(true);
		try {
			let file: Blob;
			if (format === "csv")
				file = new Blob([await source.csv()], {
					type: "text/csv;charset=utf-8",
				});
			else {
				const svg = await draw();
				setDrawing(undefined);
				if (format === "svg")
					file = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
				else file = await chartPng(svg);
			}
			saveFile(
				`${exportName(source.network, source.title, new Date())}.${format}`,
				file,
			);
			track("results_exported", { what: "chart", format });
		} catch (error) {
			toast.add({
				title: t`Could not export the chart.`,
				description:
					format === "png"
						? t`The browser could not draw the image. Try again, or download the SVG.`
						: format === "svg"
							? t`The browser could not draw the chart. Try again.`
							: problemOf(error)?.detail,
				type: "error",
			});
		} finally {
			setDrawing(undefined);
			setBusy(false);
		}
	};

	return {
		busy,
		run: (format) => void run(format),
		frame: drawing && (
			<ChartExport
				chart={drawing.chart}
				state={drawing.state}
				subtitle={drawing.subtitle}
				notes={drawing.notes}
				onDrawn={drawing.resolve}
				onError={drawing.reject}
			/>
		),
	};
}
