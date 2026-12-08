/** Read-only event validity shared by the financial and payment profiles. */
export function profileEventsAt<T extends { reversed_at?: string | null; cash_date?: string | null; created_at?: string | null }>(events: T[], asOf?: string): T[] {
  return events.filter((e) => {
    if (!asOf) return !e.reversed_at;
    const date = (e.cash_date ?? e.created_at ?? "").slice(0, 10);
    return !!date && date <= asOf && (!e.reversed_at || e.reversed_at.slice(0, 10) > asOf);
  }).map((e) => asOf && e.reversed_at ? { ...e, reversed_at: null } : e);
}

export function profileToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}