"use client";
import { FlowNavigation as Navigation } from "@nova-caelum/ui/mobile";
import type { ComponentProps, ComponentType } from "react";
import "./FlowNavigation.css";

export const FlowNavigationMembers = {
  "tonal": {
    "variant": "tonal"
  },
  "overline": {
    "variant": "overline"
  }
} as const;
type Props = ComponentProps<typeof Navigation>;
// Navigation is a native nav. No additional host or interactive layer.
const SharedNavigation: ComponentType<Props & { role: "navigation" }> = Navigation;
export function FlowNavigation(props: Props) {
  return <SharedNavigation {...props} data-entry="patterns.mobile.flowNavigation" role="navigation" />;
}
