import { createCn } from "cn/config";

// cn merges a class against the defaults only for keys listed here, so a new key in
// styles.css's shadow, radius or ease scale is added here too.
export const cn = createCn({
	extend: {
		theme: {
			shadow: ["float"],
			radius: ["panel"],
			ease: ["standard", "spring"],
		},
	},
});
