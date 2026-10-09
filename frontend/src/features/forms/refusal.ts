import { useState } from "react";
import { mapProblem, type ProblemMapping } from "./problem";

export function useRefusal<F extends string>() {
	const [refusal, setRefusal] = useState<ProblemMapping<F>>({ fields: {} });
	return {
		refusal,
		reset: () => setRefusal({ fields: {} }),
		refuse: (error: unknown, fields: readonly F[]) =>
			setRefusal(mapProblem(error, fields)),
		show: (mapping: ProblemMapping<F>) => setRefusal(mapping),
		clear: (field: F) =>
			setRefusal((current) => ({
				...current,
				fields: { ...current.fields, [field]: undefined },
			})),
	};
}

export function shownError<E>(
	refusal: string | undefined,
	meta: { isTouched: boolean; errors: readonly E[] },
): string | E | undefined {
	return refusal ?? (meta.isTouched ? meta.errors[0] : undefined);
}
