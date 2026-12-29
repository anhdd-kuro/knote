"use client";

import { useSubscription } from "@/modules/ui/ui/effects";
import { nativeApp } from "@/modules/ui/native-app";
import { appViewportContent, isMobileApp, fieldZoomViewportContent, zoomsIntoFields } from "@/modules/mobile/app-zoom";

// In the iPhone/iPad/Android app pinch-to-zoom is off (the web keeps it for
// accessibility). Surfaces that zoom on their own (whiteboard, image viewer)
// set touch-action themselves and keep working. In Safari on iPhone and iPad
// only the zoom into a tapped field is off (modules/mobile/app-zoom.ts).
export function NativeAppZoomLock() {
  useSubscription(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!isMobileApp({ FlowplanApp: nativeApp() }, navigator.userAgent)) {
      if (meta && zoomsIntoFields(navigator.userAgent, navigator.maxTouchPoints)) meta.content = fieldZoomViewportContent(meta.content);
      return () => {};
    }
    const before = meta?.content;
    if (meta) meta.content = appViewportContent(before || "width=device-width, initial-scale=1");
    document.documentElement.classList.add("native-app");
    return () => {
      if (meta && before !== undefined) meta.content = before;
      document.documentElement.classList.remove("native-app");
    };
  }, []);
  return null;
}
