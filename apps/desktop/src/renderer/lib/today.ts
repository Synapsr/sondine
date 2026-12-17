import { useEffect, useState } from "react";
import { dayOf } from "./day";

/**
 * Today's day, rendering again when the date changes: for parts that write
 * « today » or relative dates from the clock and stay open across midnight.
 */
export function useToday(): string {
  const [today, setToday] = useState(() => dayOf(Date.now()));
  useEffect(() => {
    const now = new Date();
    // A little after the next local midnight.
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    const timer = setTimeout(() => setToday(dayOf(Date.now())), next.getTime() - now.getTime());
    return () => clearTimeout(timer);
  }, [today]);
  return today;
}
