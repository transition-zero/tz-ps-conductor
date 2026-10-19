// As `pypsa.costs.annuity` (PyPSA 1.3), which allows a negative rate. A lifetime that
// is not more than 0 has no annuity.
export function annuity(rate: number, lifetime: number): number | undefined {
	if (!(lifetime > 0)) {
		return undefined;
	}
	if (lifetime === Number.POSITIVE_INFINITY) {
		return Math.max(rate, 0);
	}
	return rate === 0 ? 1 / lifetime : rate / (1 - (1 + rate) ** -lifetime);
}
