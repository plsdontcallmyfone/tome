"use client";
import NumberFlow from "@number-flow/react";
import { AnimatePresence, motion } from "motion/react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { cn } from "../lib/cn";

const INNER_RADIUS = 65; // percent of the outer radius
// Keep the centre label inside the hole: 85% of the hole's width.
const CENTER_INSET = `${(100 - 0.85 * INNER_RADIUS) / 2}%`;
const PERCENT = {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
};

/**
 * Donut of portfolio allocation. Hovering a slice (or setting
 * `activeItemId`) dims the others and shows that holding's share in the
 * centre.
 */
export function AllocationDonut({
  data,
  className,
  pieChartClassName,
  renderAssetLabel,
  activeItemId,
  onActiveItemIdChange,
}) {
  const active = data.find((item) => item.id === activeItemId);
  return (
    <div
      className={cn(
        "flex h-full flex-col items-center justify-center gap-4",
        className,
      )}
    >
      <div
        className={cn("relative aspect-square w-full", pieChartClassName)}
        onMouseLeave={() => onActiveItemIdChange?.(null)}
      >
        <ResponsiveContainer width="100%" height="100%">
          <PieChart className="[&_*]:focus:outline-none">
            <Pie
              data={data}
              dataKey="value"
              nameKey="symbol"
              cx="50%"
              cy="50%"
              innerRadius={`${INNER_RADIUS}%`}
              outerRadius="100%"
              paddingAngle={data.length > 1 ? 1.5 : 0}
              cornerRadius={data.length > 1 ? 4 : 0}
              isAnimationActive={false}
              onMouseEnter={(_, index) =>
                onActiveItemIdChange?.(data[index].id)
              }
              onClick={(_, index) => onActiveItemIdChange?.(data[index].id)}
            >
              {data.map((item) => (
                <Cell
                  key={item.id}
                  data-holding-symbol={item.symbol}
                  fill={item.color}
                  stroke={item.color}
                  className={cn(
                    "cursor-pointer transition-opacity duration-300 ease-out",
                    active && active !== item && "opacity-25",
                  )}
                />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
          style={{ paddingInline: CENTER_INSET }}
        >
          <AnimatePresence>
            {active && (
              <motion.div
                className="flex max-w-full min-w-0 flex-col items-center gap-1"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
                <NumberFlow
                  value={active.percentage / 100}
                  format={PERCENT}
                  className="font-display text-xl leading-none font-medium text-text-primary"
                />
                <div className="flex max-w-full min-w-0 items-center gap-1">
                  {renderAssetLabel?.(active)}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
