import { Component, type ReactNode } from "react";

/** Draws `fallback` in place of a map whose lazy chunk failed to load. */
export class MapChunkBoundary extends Component<
	{ fallback: ReactNode; children: ReactNode },
	{ failed: boolean }
> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? this.props.fallback : this.props.children;
	}
}
