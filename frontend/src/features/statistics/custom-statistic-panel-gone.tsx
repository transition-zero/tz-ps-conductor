import { isNotFound } from "@tanstack/react-router";
import { Component, type ReactNode } from "react";

/**
 * The panel and the delete confirm live in the shell, so a not-found thrown by one of their reads would replace
 * the whole app with the shell's not-found page, and they would throw it again on
 * the next page. A not-found below this closes the overlay instead.
 */
export class CustomStatisticPanelGone extends Component<
	{ onGone: () => void; children: ReactNode },
	{ gone: boolean; error: unknown }
> {
	state = { gone: false, error: undefined as unknown };

	static getDerivedStateFromError(error: unknown) {
		return isNotFound(error) ? { gone: true } : { error };
	}

	componentDidCatch(error: unknown) {
		if (isNotFound(error)) this.props.onGone();
	}

	render() {
		if (this.state.error !== undefined) throw this.state.error;
		return this.state.gone ? null : this.props.children;
	}
}
