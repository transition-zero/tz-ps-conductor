import { expect, test } from "vitest";
import { workflowExpressionNetwork } from "@/features/workflows/utils";
import { RAISE_GAS } from "@/test/workflows";

test.each([
	[{ project: "Demo", name: "short-of-supply" }, null],
	[{ project: "Demo", name: "short-of-supply", version_id: "v-7" }, "v-7"],
])(
	"completes expressions against the version the Load default %j names",
	(input, version) => {
		// Arrange
		const form = structuredClone(RAISE_GAS);
		form.variables[0] = {
			name: "base",
			type: "NetworkRef",
			framework: "pypsa",
			default: input,
		};

		// Act
		const network = workflowExpressionNetwork(form);

		// Assert
		expect(network?.version_id).toBe(version);
	},
);
