"use client";
import { Alert as SharedAlert } from "@nova-caelum/ui";
import type { ComponentProps } from "react";
import "./Alert.css";

export const AlertMembers = {
  "permission": {
    "material": "tonal",
    "tone": "progress",
    "edge": "system",
    "glow": true
  },
  "question": {
    "material": "glass",
    "tone": "none",
    "edge": "system",
    "glow": true
  }
} as const;
export function Alert(props: ComponentProps<typeof SharedAlert>) {
  return <SharedAlert {...props} data-entry="overlays.shared.alert" role="group" />;
}
