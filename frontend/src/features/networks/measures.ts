import { calledFunctions } from "@tz-ps-conductor/sdk/expressions/calls";
import type { FrameworkMeasures } from "@tz-ps-conductor/sdk/generated/model/frameworkMeasures";
import type { MeasureDescription } from "@tz-ps-conductor/sdk/generated/model/measureDescription";

export function measuresOf(
	published: FrameworkMeasures | undefined,
): MeasureDescription[] {
	return published === undefined
		? []
		: [...published.measures, ...published.built_ins];
}

export function findMeasure(
	published: FrameworkMeasures | undefined,
	name: string,
): MeasureDescription | undefined {
	return measuresOf(published).find((measure) => measure.name === name);
}

/** The measures and built-ins `expression` calls, once each, in the order first called. */
export function calledMeasures(
	published: FrameworkMeasures | undefined,
	expression: string,
): MeasureDescription[] {
	return calledFunctions(expression).flatMap((name) => {
		const measure = findMeasure(published, name);
		return measure === undefined ? [] : [measure];
	});
}
