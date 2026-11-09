import { createCn } from "cn/config";

// cn merges a class against the defaults only for keys listed here, so a new key in
// styles.css's shadow, radius, spacing, ease or duration scale is added here too.
export const cn = createCn({
	extend: {
		theme: {
			shadow: ["float", "segment"],
			radius: ["panel", "toolbar", "float", "badge"],
			spacing: [
				"control",
				"control-sm",
				"row",
				"header",
				"shell-top",
				"tab-row",
			],
			ease: ["standard", "spring"],
		},
		classGroups: {
			duration: [{ duration: ["fast", "base", "flourish"] }],
		},
	},
});
