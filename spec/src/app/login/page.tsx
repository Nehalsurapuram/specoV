"use client";

import { Headset, LineChart, Loader2, ShieldCheck, Workflow } from "lucide-react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface DemoUser {
  name: string;
  email: string;
  role: "support_agent" | "finance_analyst" | "admin";
}

const ROLE_META = {
  support_agent: { label: "Support agent", icon: Headset, blurb: "Products, payments, event logs, diagnosis" },
  finance_analyst: { label: "Finance analyst", icon: LineChart, blurb: "+ generate and export reports" },
  admin: { label: "Admin", icon: ShieldCheck, blurb: "Everything, incl. PII, audit log, all history" },
} as const;

export default function LoginPage() {
  const router = useRouter();
  const [users, setUsers] = useState<DemoUser[]>([]);
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/demo-users")
      .then((r) => r.json() as Promise<{ users: DemoUser[]; password?: string }>)
      .then((d) => {
        setUsers(d.users);
        if (d.password) setPassword(d.password);
      })
      .catch(() => undefined);
  }, []);

  const login = async (as: string, pw: string) => {
    setBusy(as);
    setError(null);
    const res = await signIn("credentials", { email: as, password: pw, redirect: false });
    if (res?.error) {
      setError("Invalid email or password.");
      setBusy(null);
      return;
    }
    router.replace("/products");
    router.refresh();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-6">
      <div className="w-full max-w-3xl space-y-6">
        <div className="text-center">
          <div className="inline-flex items-center gap-2 text-2xl font-semibold">
            <Workflow className="size-7 text-sky-600" /> WebIntentOS
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Say the goal. The console finds the shortest valid path, runs it in the real UI, and verifies every step.</p>
        </div>
        {users.length > 0 && (
          <div className="grid gap-4 md:grid-cols-3" data-testid="role-switcher">
            {(Object.keys(ROLE_META) as Array<keyof typeof ROLE_META>).map((role) => {
              const meta = ROLE_META[role];
              const Icon = meta.icon;
              return (
                <Card key={role}>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Icon className="size-4 text-sky-600" /> {meta.label}
                    </CardTitle>
                    <CardDescription>{meta.blurb}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-1.5">
                    {users
                      .filter((u) => u.role === role)
                      .map((u) => (
                        <Button key={u.email} variant="outline" className="w-full justify-between" disabled={busy !== null} onClick={() => login(u.email, password)}>
                          {u.name}
                          {busy === u.email ? <Loader2 className="animate-spin" /> : <span className="text-xs text-muted-foreground">{u.email}</span>}
                        </Button>
                      ))}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
        <Card className="mx-auto max-w-sm">
          <CardHeader>
            <CardTitle>Sign in</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void login(email, password);
              }}
            >
              <Input type="email" placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
              <Input type="password" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="submit" className="w-full" disabled={busy !== null}>
                Sign in
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
