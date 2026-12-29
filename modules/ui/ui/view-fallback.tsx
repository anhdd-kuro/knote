"use client";
// A part of the app that fails while it renders: the same message as for one
// that could not load (load-view.tsx) instead of an empty screen.
import { Component, type ReactNode } from "react";
import { CHECK_EVENT } from "@/modules/platform/stale-copy";
import { ViewUnavailable } from "./load-view";

export class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error(error);
    window.dispatchEvent(new Event(CHECK_EVENT));
  }
  render() {
    return this.state.failed ? <ViewUnavailable onRetry={() => this.setState({ failed: false })} /> : this.props.children;
  }
}
