import { useEffect, useRef, useState } from "react";

interface DecimalInputProps {
  value: number | undefined;
  onChange: (next: number | undefined) => void;
  min?: number;
  max?: number;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  "data-testid"?: string;
}

/**
 * A numeric input that lets users type decimals naturally (e.g. "285.5",
 * "87.5") without the trailing dot being stripped by `Number()` coercion.
 *
 * Internally we keep the raw string the user is typing so partial values like
 * "285." remain visible. On every change we parse it; if the parse succeeds
 * and respects min/max, we emit a number, otherwise we emit `undefined`.
 * Using inputMode="decimal" gives mobile users the right keyboard.
 */
export function DecimalInput({
  value,
  onChange,
  min,
  max,
  placeholder,
  className,
  ariaLabel,
  "data-testid": dataTestid,
}: DecimalInputProps) {
  const [text, setText] = useState<string>(value === undefined ? "" : String(value));
  const lastEmitted = useRef<number | undefined>(value);

  useEffect(() => {
    if (value !== lastEmitted.current) {
      setText(value === undefined ? "" : String(value));
      lastEmitted.current = value;
    }
  }, [value]);

  const handleChange = (raw: string) => {
    const cleaned = raw.replace(/,/g, ".");
    if (cleaned !== "" && !/^-?\d*\.?\d*$/.test(cleaned)) return;
    setText(cleaned);
    if (cleaned === "" || cleaned === "." || cleaned === "-" || cleaned === "-.") {
      lastEmitted.current = undefined;
      onChange(undefined);
      return;
    }
    const n = Number(cleaned);
    if (!Number.isFinite(n)) {
      lastEmitted.current = undefined;
      onChange(undefined);
      return;
    }
    if (min !== undefined && n < min) return;
    if (max !== undefined && n > max) return;
    lastEmitted.current = n;
    onChange(n);
  };

  const handleBlur = () => {
    if (text === "" || text === "." || text === "-" || text === "-.") return;
    const n = Number(text);
    if (Number.isFinite(n)) setText(String(n));
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      data-testid={dataTestid}
      placeholder={placeholder}
      value={text}
      onChange={e => handleChange(e.target.value)}
      onBlur={handleBlur}
      className={className}
    />
  );
}
