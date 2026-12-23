import { clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge about the custom layer and type-scale utilities so a
// later class (e.g. `text-widget-title`) correctly replaces an earlier one.
const merge = extendTailwindMerge({
  extend: {
    classGroups: {
      z: [
        {
          z: [
            "elevated",
            "elevated-2",
            "anchored-panel",
            "anchored-panel-raised",
            "page-chrome",
            "skip-link",
            "popover",
            "popover-raised",
            "modal-overlay",
            "modal",
            "popover-over-modal",
            "toast",
            "popover-over-toast",
            "tooltip",
          ],
        },
      ],
      "font-size": [
        {
          text: [
            "display",
            "numbers-large",
            "title-large",
            "title-medium",
            "body-medium",
            "body-small",
            "body-small-emphasized",
            "button",
            "caption-medium",
            "caption-small",
            "widget-title",
            "widget-hero",
            "widget-stat",
            "widget-section",
            "widget-body",
            "widget-caption",
            "widget-axis",
          ],
        },
      ],
    },
  },
});

/** Join class names, resolving conflicting Tailwind utilities (last wins). */
export function cn(...inputs) {
  return merge(clsx(inputs));
}
