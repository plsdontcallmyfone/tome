"use client";
import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";

const PopoverContext = createContext(null);

const RADIUS = { md: "rounded-md", lg: "rounded-lg", xl: "rounded-xl" };
const PADDING = { none: "", sm: "p-1", md: "p-4" };

/**
 * Minimal anchored popover: click the trigger to toggle, click outside or
 * press Escape to dismiss. The popup renders in the opposite theme.
 */
function PopoverRoot({ children, handle, open: controlled, onOpenChange }) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const ownTrigger = useRef(null);
  const open = controlled ?? uncontrolled;
  const setOpen = onOpenChange ?? setUncontrolled;
  // A detached trigger shares its element through the handle.
  const trigger = handle ?? ownTrigger;
  return (
    <PopoverContext.Provider value={{ open, setOpen, trigger }}>
      {children}
    </PopoverContext.Provider>
  );
}

function Trigger({
  className,
  children,
  handle,
  render,
  nativeButton: _nativeButton,
  disabled,
  ref,
  ...rest
}) {
  const context = useContext(PopoverContext);
  if (handle) {
    // Detached trigger: decorate the supplied element instead of a button.
    const attach = (node) => {
      handle.current = node;
      if (typeof ref === "function") ref(node);
    };
    if (typeof render === "function") return render({ ref: attach });
    return isValidElement(render)
      ? cloneElement(render, { ref: attach, ...(disabled ? {} : rest) })
      : null;
  }
  const { open, setOpen, trigger } = context;
  return (
    <button
      type="button"
      ref={trigger}
      aria-expanded={open}
      data-popup-open={open ? "" : undefined}
      className={className}
      onClick={() => setOpen(!open)}
      {...rest}
    >
      {children}
    </button>
  );
}

function Popup({
  label,
  align = "center",
  side = "bottom",
  surface = "default",
  sideOffset = 8,
  padding = "md",
  radius = "lg",
  className,
  children,
}) {
  const { open, setOpen, trigger } = useContext(PopoverContext);
  const popup = useRef(null);
  const [position, setPosition] = useState(null);
  const [entered, setEntered] = useState(false);

  useLayoutEffect(() => {
    if (!open) return void setPosition(null);
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const width = popup.current?.offsetWidth ?? 0;
      if (!anchor) return;
      const left =
        align === "start"
          ? anchor.left
          : align === "end"
            ? anchor.right - width
            : anchor.left + anchor.width / 2 - width / 2;
      const height = popup.current?.offsetHeight ?? 0;
      setPosition({
        top:
          side === "top"
            ? anchor.top - sideOffset - height
            : anchor.bottom + sideOffset,
        left: Math.max(8, Math.min(left, innerWidth - width - 8)),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, align, side, sideOffset, trigger]);

  useEffect(() => {
    if (!open) return void setEntered(false);
    const frame = requestAnimationFrame(() => setEntered(true));
    const onPointerDown = (event) => {
      if (
        !popup.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false);
    };
    const onKeyDown = (event) => event.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, setOpen, trigger]);

  if (!open) return null;
  return createPortal(
    <div
      className="fixed z-popover max-w-[calc(100vw-16px)]"
      style={{
        top: position?.top ?? 0,
        left: position?.left ?? 0,
        visibility: position ? "visible" : "hidden",
      }}
    >
      <div
        ref={popup}
        role="dialog"
        aria-label={label}
        data-side={side}
        className={cn(
          "outline-none transition-[translate,opacity] duration-150 ease-out motion-reduce:transition-none",
          surface === "inverted"
            ? "bg-surface-inverted text-text-inverted-primary shadow-lg"
            : "dark border-0 bg-surface-secondary text-text-primary shadow-none",
          RADIUS[radius],
          PADDING[padding],
          entered ? "translate-y-0 opacity-100" : "-translate-y-1 opacity-0",
          className,
        )}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export const Popover = Object.assign(PopoverRoot, {
  Trigger,
  Popup,
  /** Links a trigger rendered elsewhere to a popover. */
  createHandle: () => ({ current: null }),
});
