"use client";

import { useEffect, useState } from "react";
import { Cloud, CloudOff } from "lucide-react";
import { Panel } from "@/components/ui-kit";
import { STORAGE_KEYS, useLocalState } from "@/lib/storage";
import { getSupabase, supabaseConfigured } from "@/lib/supabase";
import type { AlertChannel, AlertKind, AlertRule } from "@/lib/types";

const NUMERIC_KINDS = new Set([
  "price_above",
  "price_below",
  "change_up",
  "change_down",
  "volume_spike",
]);

/**
 * Optional account sync. Without NEXT_PUBLIC_SUPABASE_* this panel explains the
 * local path (export → delivery worker) and makes no network calls; with them it
 * mirrors the browser's rules into public.alert_rules so the backend worker can
 * email fires for this user from any machine.
 */
export function CloudSync() {
  const configured = supabaseConfigured();
  const { value: rules, setValue: setRules, hydrated } = useLocalState<AlertRule[]>(
    STORAGE_KEYS.alerts,
    [],
  );
  const [email, setEmail] = useState("");
  const [account, setAccount] = useState<{ id: string; email: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const client = getSupabase();
    if (!client) return;
    const read = () =>
      client.auth.getSession().then(({ data }) => {
        const user = data.session?.user;
        if (user) setAccount({ id: user.id, email: user.email ?? "" });
      });
    void read();
    const { data: sub } = client.auth.onAuthStateChange((_event, session) => {
      const user = session?.user;
      setAccount(user ? { id: user.id, email: user.email ?? "" } : null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await action());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Sync failed.");
    } finally {
      setBusy(false);
    }
  }

  function sendLink() {
    const client = getSupabase();
    if (!client) return;
    void run(async () => {
      const { error } = await client.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: `${window.location.origin}/alerts` },
      });
      return error ? error.message : `Sign-in link sent to ${email}.`;
    });
  }

  function pushRules() {
    const client = getSupabase();
    if (!client || !account) return;
    void run(async () => {
      const rows = rules.map((rule) => ({
        user_id: account.id,
        symbol: rule.symbol.toUpperCase(),
        kind: rule.kind,
        value: String(rule.value),
        channels: rule.channels,
        active: rule.active,
        note: rule.note ?? "",
      }));
      const { error } = await client
        .from("alert_rules")
        .upsert(rows, { onConflict: "user_id,symbol,kind,value" });
      return error ? error.message : `Pushed ${rows.length} rule(s) to the cloud.`;
    });
  }

  function pullRules() {
    const client = getSupabase();
    if (!client || !account) return;
    void run(async () => {
      const { data, error } = await client
        .from("alert_rules")
        .select("id,symbol,kind,value,channels,active,note,created_at")
        .eq("user_id", account.id)
        .order("created_at");
      if (error) return error.message;
      const restored: AlertRule[] = (data ?? []).map((row) => ({
        id: String(row.id),
        symbol: String(row.symbol).toUpperCase(),
        kind: row.kind as AlertKind,
        value: NUMERIC_KINDS.has(row.kind) ? Number(row.value) : String(row.value),
        channels: (row.channels ?? ["app"]) as AlertChannel[],
        active: Boolean(row.active),
        note: row.note ?? "",
        createdAt: String(row.created_at),
      }));
      setRules(restored);
      return `Pulled ${restored.length} rule(s) into this browser.`;
    });
  }

  function saveDigestEmail(enabled: boolean) {
    const client = getSupabase();
    if (!client || !account) return;
    void run(async () => {
      const { error } = await client.from("user_preferences").upsert({
        user_id: account.id,
        email: account.email,
        alert_email_enabled: enabled,
      });
      return error
        ? error.message
        : enabled
          ? `Worker may email ${account.email}.`
          : "Email delivery switched off for this account.";
    });
  }

  if (!configured) {
    return (
      <Panel title="Cloud account" subtitle="Optional — sync is off in this deployment">
        <p className="flex items-start gap-2 text-xs text-[var(--muted-foreground)]">
          <CloudOff className="mt-0.5 size-4 shrink-0" />
          <span>
            Set <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
            <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> (and apply migration 004) to store rules in{" "}
            <code>alert_rules</code> and let the worker deliver them from any machine. Until then
            rules live in this browser and reach the worker through the JSON export above.
          </span>
        </p>
      </Panel>
    );
  }

  return (
    <Panel
      title="Cloud account"
      subtitle={account ? `Signed in as ${account.email || account.id}` : "Magic-link sign in"}
      actions={
        account ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                await getSupabase()?.auth.signOut();
                return "Signed out.";
              });
            }}
            className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted-foreground)] hover:border-[var(--brand)] hover:text-foreground"
          >
            sign out
          </button>
        ) : null
      }
    >
      {!account ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            type="email"
            placeholder="you@example.com"
            className="min-w-0 flex-1 rounded border border-[var(--input)] bg-[var(--secondary)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--brand)]"
          />
          <button
            type="button"
            disabled={busy || !email.includes("@")}
            onClick={sendLink}
            className="rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            Send sign-in link
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !hydrated || rules.length === 0}
              onClick={pushRules}
              className="inline-flex items-center gap-1.5 rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              <Cloud className="size-3.5" />
              Push {rules.length} rule(s)
            </button>
            <button
              type="button"
              disabled={busy || !hydrated}
              onClick={pullRules}
              className="rounded border border-[var(--border)] px-2.5 py-1.5 text-xs hover:border-[var(--brand)]"
            >
              Pull into this browser
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => saveDigestEmail(true)}
              className="rounded border border-[var(--border)] px-2.5 py-1.5 text-xs hover:border-[var(--brand)]"
            >
              Allow email alerts
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => saveDigestEmail(false)}
              className="rounded border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--muted-foreground)] hover:border-[var(--down)]"
            >
              Mute email
            </button>
          </div>
          <p className="text-[11px] text-[var(--muted-foreground)]">
            The delivery worker reads <code>alert_rules</code> with{" "}
            <code>python -m jobs.deliver_alerts --from-db --queue</code> and emails the address
            saved here.
          </p>
        </div>
      )}
      {message && <p className="mt-2 text-xs text-[var(--muted-foreground)]">{message}</p>}
    </Panel>
  );
}
