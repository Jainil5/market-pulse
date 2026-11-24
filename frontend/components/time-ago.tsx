"use client";

import { useEffect, useState } from "react";
import { timeAgo } from "@/lib/format";

/**
 * Relative timestamps are rendered after mount: the server pass has no clock
 * (a `Date.now()` during prerender is rejected by cacheComponents validation),
 * so the HTML carries the absolute date and the browser upgrades it in place.
 */
export function TimeAgo({
  iso,
  className,
}: {
  iso: string | null | undefined;
  className?: string;
}) {
  const [relative, setRelative] = useState<string | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRelative(timeAgo(iso));
  }, [iso]);

  if (!iso) return <span className={className}>—</span>;
  // ISO-derived (UTC) so the server pass and the browser agree on this title.
  const absolute = `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
  return (
    <span className={className} title={absolute}>
      {relative ?? iso.slice(0, 10)}
    </span>
  );
}
