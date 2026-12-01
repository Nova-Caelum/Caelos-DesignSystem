"use client";
import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode } from 'react';
import './Button.css';

export type ButtonVariant = "primary" | "tonal" | "text";
export type ButtonState = "default" | "hover" | "pressed" | "success" | "focus" | "disabled";
export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  children?: ReactNode;
  layers?: Partial<Record<string, ReactNode>>;
  variant?: "primary" | "tonal" | "text";
  state?: "default" | "hover" | "pressed" | "success" | "focus" | "disabled";
};

export function Button({
  children,
  layers,
  onKeyDown,
  state = 'default',
  variant = "tonal",
  ...props
}: ButtonProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') event.currentTarget.blur();
    onKeyDown?.(event);
  };

  return (
    <button
      {...props}
      className={["caelos-controls-shared-button", props.className].filter(Boolean).join(' ')}
      data-entry="controls.shared.button"
      data-state={props.disabled ? 'disabled' : state}
      data-variant={variant}
      onKeyDown={handleKeyDown}
    >
      <span data-entry="controls.shared.button" data-variant={variant} data-layer="root">
      {layers?.["root"] ?? children}
      </span>
    </button>
  );
}
