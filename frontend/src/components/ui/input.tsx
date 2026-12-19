import * as React from "react";

import { cn } from "@/lib/utils";

const fieldClass =
  "w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:bg-white disabled:cursor-not-allowed disabled:opacity-60";

/** Keys a browser number input accepts that a non-negative quantity never needs. */
const NON_NEGATIVE_BLOCKED_KEYS = new Set(["-", "+", "e", "E"]);

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, onKeyDown, onPaste, onChange, ...props }, ref) => {
    // A number field with min >= 0 (counts, amounts, years) must not take a sign or exponent.
    const nonNegative = props.type === "number" && props.min !== undefined && Number(props.min) >= 0;
    if (!nonNegative) {
      return <input ref={ref} className={cn(fieldClass, className)} onKeyDown={onKeyDown} onPaste={onPaste} onChange={onChange} {...props} />;
    }
    return (
      <input
        ref={ref}
        className={cn(fieldClass, className)}
        inputMode="numeric"
        {...props}
        onKeyDown={(event) => {
          if (NON_NEGATIVE_BLOCKED_KEYS.has(event.key)) event.preventDefault();
          onKeyDown?.(event);
        }}
        onPaste={(event) => {
          if (!/^\d*\.?\d*$/.test(event.clipboardData.getData("text").trim())) event.preventDefault();
          onPaste?.(event);
        }}
        onChange={(event) => {
          // Drop leading zeros ("00002" -> "2") and anything negative that slipped through.
          const raw = event.target.value;
          if (raw.startsWith("-")) event.target.value = "";
          else if (/^0\d/.test(raw)) event.target.value = raw.replace(/^0+(?=\d)/, "");
          onChange?.(event);
        }}
      />
    );
  },
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => <textarea ref={ref} className={cn(fieldClass, "min-h-24", className)} {...props} />,
);
Textarea.displayName = "Textarea";

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => <select ref={ref} className={cn(fieldClass, className)} {...props} />,
);
Select.displayName = "Select";

export function Field({
  label,
  htmlFor,
  hint,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-medium text-slate-700">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}
