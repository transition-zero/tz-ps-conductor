import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { FailureReason } from "@tz-ps-conductor/sdk/generated/model/failureReason";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { formatDate } from "#/lib/format-date";

export function isPartlyConverged(run: Run): boolean {
	return run.warnings.some(({ type }) => type === "pf-not-converged");
}

export const PARTLY_CONVERGED = "partly converged";

export function isInFlight(run: Run | undefined): boolean {
	return run?.status === "queued" || run?.status === "running";
}

const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹";

function superscript(exponent: number): string {
	const digits = [...String(Math.abs(exponent))]
		.map((digit) => SUPERSCRIPT[Number(digit)])
		.join("");
	return exponent < 0 ? `⁻${digits}` : digits;
}

const NON_FINITE: Record<Exclude<ExtendedFloat, number>, string> = {
	Infinity: "∞",
	"-Infinity": "−∞",
	NaN: "not a number",
};

export function formatObjective(value: ExtendedFloat): string {
	if (typeof value === "string") {
		return NON_FINITE[value];
	}
	const magnitude = Math.abs(value);
	if (magnitude !== 0 && (magnitude > 1e12 || magnitude < 1e-3)) {
		const [mantissa = "", exponent = "0"] = value.toExponential(3).split("e");
		return `${String(Number(mantissa)).replace("-", "−")} × 10${superscript(Number(exponent))}`;
	}
	return value
		.toLocaleString(
			"en-GB",
			magnitude >= 1e6
				? { maximumFractionDigits: 0 }
				: { maximumSignificantDigits: 6 },
		)
		.replace("-", "−");
}

export function fullObjective(value: ExtendedFloat): string {
	return typeof value === "string"
		? NON_FINITE[value]
		: value.toLocaleString("en-GB", { maximumFractionDigits: 20 });
}

export function failureWords(reason: FailureReason): string {
	return reason.replaceAll("_", " ");
}

export function formatElapsed(seconds: number): string {
	const whole = Math.max(0, Math.floor(seconds));
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = whole % 60;
	if (h > 0) {
		return `${h}h ${m}m`;
	}
	return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function formatSolveTime(seconds: number): string {
	return seconds < 10
		? `${Math.max(0, seconds).toFixed(1)}s`
		: formatElapsed(seconds);
}

const CLOCK = new Intl.DateTimeFormat("en-GB", {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
});

export function formatClock(iso: string): string {
	return CLOCK.format(new Date(iso));
}

export function formatMoment(iso: string): string {
	return `${formatDate(iso)} ${formatClock(iso)}`;
}

// Storage that keeps one version cannot name the version a run read, only its time. A
// run reads the version current at submission and fails if that is gone, so a queued
// run's submit time is accurate.
export function formatNetworkAsRead(
	run: Pick<Run, "started_at" | "submitted_at">,
) {
	return `the network as it was at ${formatMoment(run.started_at ?? run.submitted_at)}`;
}
