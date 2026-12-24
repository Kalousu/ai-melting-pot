export type Config = {
  port: number;
  dbPath: string;
  publicUrl: string;
  github: {
    clientId: string | null;
    clientSecret: string | null;
    webhookSecret: string | null;
    token: string | null;
    repo: string | null;
    pollMinutes: number;
  };
  devLogin: boolean;
  retentionDays: number;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const publicUrl = (env.AMP_PUBLIC_URL ?? "http://localhost:8787").replace(/\/+$/, "");
  const devLogin = env.AMP_DEV_LOGIN === "1";
  if (devLogin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicUrl)) {
    throw new Error("AMP_DEV_LOGIN is only allowed with a localhost AMP_PUBLIC_URL");
  }
  return {
    port: Number(env.PORT ?? 8787),
    dbPath: env.AMP_DB_PATH ?? "./data/relay.sqlite",
    publicUrl,
    github: {
      clientId: env.GITHUB_CLIENT_ID ?? null,
      clientSecret: env.GITHUB_CLIENT_SECRET ?? null,
      webhookSecret: env.GITHUB_WEBHOOK_SECRET ?? null,
      token: env.GITHUB_TOKEN ?? null,
      repo: env.GITHUB_REPO ?? null,
      pollMinutes: Number(env.GITHUB_POLL_MINUTES ?? 5),
    },
    devLogin,
    retentionDays: Number(env.AMP_RETENTION_DAYS ?? 90),
  };
}
