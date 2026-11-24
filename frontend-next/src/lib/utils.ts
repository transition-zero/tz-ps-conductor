import { createCn } from "cn/config";

export const cn = createCn({
	extend: {
		theme: {
			shadow: ["float", "menu"],
			ease: ["standard", "spring", "out-quint"],
		},
	},
});
