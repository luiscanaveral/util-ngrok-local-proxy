import { spawn, execSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createConnection } from "net";

const __dirname = dirname(fileURLToPath(import.meta.url));

const NGROK_API = "http://127.0.0.1:4040/api/tunnels";
const MF_HOME = resolve(__dirname, "..", "troca-mf-home");
const CUSTOMER_API = resolve(__dirname, "..", "troca-customer-api");
const ENV_FILE = resolve(MF_HOME, ".env");
const SUPABASE_CONFIG = resolve(CUSTOMER_API, "supabase", "config.toml");
const NEXT_CONFIG = resolve(MF_HOME, "next.config.ts");
const NGROK_CONFIG = resolve(__dirname, "ngrok.yml");

function log(msg) {
  console.log(`[proxy] ${msg}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function killPort(port) {
  try {
    execSync(`lsof -ti :${port} | xargs kill -9 2>/dev/null`, { stdio: "ignore" });
    log(`Killed processes on port ${port}`);
  } catch {}
  await sleep(1000);
}

function checkPort(port) {
  return new Promise((resolve) => {
    const sock = createConnection(port, "127.0.0.1", () => {
      sock.end();
      resolve(true);
    });
    sock.on("error", () => resolve(false));
    sock.setTimeout(1000, () => {
      sock.destroy();
      resolve(false);
    });
  });
}

async function waitForPort(port, retries = 30) {
  for (let i = 0; i < retries; i++) {
    if (await checkPort(port)) return;
    await sleep(1000);
  }
  throw new Error(`Timeout waiting for port ${port}`);
}

async function getTunnels() {
  try {
    const res = await fetch(NGROK_API);
    const data = await res.json();
    const tunnels = {};
    for (const t of data.tunnels ?? []) {
      tunnels[t.name] = t.public_url;
    }
    return tunnels;
  } catch {
    return null;
  }
}

async function waitForTunnels(names, retries = 30) {
  for (let i = 0; i < retries; i++) {
    const tunnels = await getTunnels();
    if (tunnels) {
      const allFound = names.every((n) => tunnels[n]);
      if (allFound) return tunnels;
    }
    await sleep(1000);
  }
  return null;
}

function updateEnv(tunnels) {
  const appUrl = tunnels["troca-app"];
  const apiUrl = tunnels["troca-supabase"];
  const glitchtipUrl = tunnels["troca-glitchtip"];

  const env = readFileSync(ENV_FILE, "utf-8");
  const updated = env
    .replace(/^NEXT_PUBLIC_SUPABASE_URL=.*$/m, `NEXT_PUBLIC_SUPABASE_URL=${apiUrl ?? "http://127.0.0.1:54321"}`)
    .replace(/^NEXT_PUBLIC_REDIRECT_URL=.*$/m, `NEXT_PUBLIC_REDIRECT_URL=${appUrl}`)
    .replace(/^(NEXT_PUBLIC_GLITCHTIP_DSN=https?:\/\/[^@]+@).+(\/\d+)$/m, `$1${glitchtipUrl ? new URL(glitchtipUrl).host : "localhost:8000"}$2`);

  writeFileSync(ENV_FILE, updated);
  log(`Updated ${ENV_FILE}`);
}

function updateSupabaseConfig(tunnels) {
  const appUrl = tunnels["troca-app"];
  const callbackUrl = `${appUrl}/api/auth/facebook-callback`;
  let content = readFileSync(SUPABASE_CONFIG, "utf-8");

  const redirectMatch = content.match(/^redirect_uri = "(.+?)"$/m);
  if (redirectMatch && redirectMatch[1] !== callbackUrl) {
    content = content.replace(/^(redirect_uri = ").+(")$/m, `$1${callbackUrl}$2`);
    log(`Updated redirect_uri -> ${callbackUrl}`);
  }

  if (content.includes(`site_url = "`) && !content.includes(`site_url = "${appUrl}"`)) {
    content = content.replace(/^site_url = ".+"$/m, `site_url = "${appUrl}"`);
    log(`Updated site_url -> ${appUrl}`);
  }

  const redirectUrl = `${appUrl}/auth/callback`;
  if (!content.includes(redirectUrl)) {
    content = content.replace(
      /^additional_redirect_urls = \[([\s\S]*?)\]$/m,
      `additional_redirect_urls = [$1  "${redirectUrl}",\n]`,
    );
    log(`Updated additional_redirect_urls -> ${redirectUrl}`);
  }

  writeFileSync(SUPABASE_CONFIG, content);
}

function updateNextConfig(tunnels) {
  const appUrl = tunnels["troca-app"];
  const hostname = new URL(appUrl).hostname;
  const config = readFileSync(NEXT_CONFIG, "utf-8");
  const domainGlob = `"*.${hostname.split(".").slice(1).join(".")}"`;
  if (!config.includes(domainGlob)) {
    const updated = config.replace(/allowedDevOrigins:\s*\[[^\]]*\]/, `allowedDevOrigins: [${domainGlob}]`);
    writeFileSync(NEXT_CONFIG, updated);
    log(`Updated ${NEXT_CONFIG} allowedDevOrigins -> ${domainGlob}`);
  }
}

async function main() {
  const cmd = process.argv[2];

  if (cmd === "start") {
    log("Starting ngrok tunnels...");
    const ngrok = spawn("ngrok", ["start", "--config", NGROK_CONFIG, "troca-app", "troca-supabase", "troca-glitchtip", "--log=stdout"], {
      stdio: "inherit",
      detached: true,
    });
    ngrok.unref();

    const tunnels = await waitForTunnels(["troca-app", "troca-glitchtip"]);

    log(`  App:        ${tunnels["troca-app"]}`);
    log(`  Supabase:   ${tunnels["troca-supabase"]}`);
    log(`  GlitchTip:  ${tunnels["troca-glitchtip"]}`);
    log("");

    updateEnv(tunnels);
    updateSupabaseConfig(tunnels);
    updateNextConfig(tunnels);

    log("\nDone. Restart your dev server to pick up the new .env");
    log("  cd ../troca-mf-home && npm run dev\n");
    return;
  }

  if (cmd === "restart") {
    log("Killing existing processes...");
    await killPort(3000);
    await killPort(54321);
    try { execSync("pkill -f 'ngrok start'", { stdio: "ignore" }); } catch {}
    await sleep(1000);

    log("Starting dev server...");
    spawn("npm", ["run", "dev"], {
      cwd: MF_HOME,
      stdio: "inherit",
      detached: true,
    });

    log("Starting ngrok tunnels...");
    const ngrok = spawn("ngrok", ["start", "--config", NGROK_CONFIG, "troca-app", "troca-supabase", "troca-glitchtip", "--log=stdout"], {
      cwd: MF_HOME,
      stdio: "inherit",
      detached: true,
    });
    ngrok.unref();

    const tunnels = await waitForTunnels(["troca-app", "troca-glitchtip"]);

    log(`  App:        ${tunnels["troca-app"]}`);
    log(`  Supabase:   ${tunnels["troca-supabase"]}`);
    log(`  GlitchTip:  ${tunnels["troca-glitchtip"]}`);

    updateEnv(tunnels);
    updateSupabaseConfig(tunnels);
    updateNextConfig(tunnels);

    log("\n=== Ready ===");
    log(`  Open: ${tunnels["troca-app"]}/login`);
    log("");

    // keep alive
    await new Promise(() => {});
    return;
  }

  if (cmd === "stop") {
    log("Stopping ngrok tunnels...");
    const tunnels = await getTunnels();
    if (tunnels) {
      for (const name of Object.keys(tunnels)) {
        try {
          await fetch(`http://127.0.0.1:4040/api/tunnels/${name}`, { method: "DELETE" });
          log(`  Stopped tunnel: ${name}`);
        } catch {}
      }
    }
    try { execSync("pkill -f 'ngrok start'", { stdio: "ignore" }); } catch {}
    log("Ngrok stopped");
    return;
  }

  if (cmd === "usage") {
    try {
      const res = await fetch("http://127.0.0.1:4040/api/tunnels");
      const { tunnels } = await res.json();
      log(`Active tunnels: ${tunnels.length}`);
      for (const t of tunnels) {
        const conns = t.metrics?.conns ?? {};
        const http = t.metrics?.http ?? {};
        log(`  ${t.name} (${t.public_url})`);
        log(`    connections: total=${conns.count ?? 0}  rate=${conns.rate1?.toFixed(2) ?? 0}/s  p50=${conns.p50 ?? 0}ms`);
        log(`    requests:    total=${http.count ?? 0}  rate=${http.rate1?.toFixed(2) ?? 0}/s  p50=${http.p50 ?? 0}ms`);
      }
    } catch {
      log("Ngrok not running. Start it first with: node start.mjs start");
    }
    return;
  }

  if (cmd === "urls") {
    const tunnels = await getTunnels();
    if (!tunnels || !tunnels["troca-app"]) {
      log("Ngrok not running. Start it first with: node start.mjs start");
      process.exit(1);
    }
    log(`  App:        ${tunnels["troca-app"]}`);
    log(`  Supabase:   ${tunnels["troca-supabase"]}`);
    log(`  GlitchTip:  ${tunnels["troca-glitchtip"]}`);
    return;
  }

  log("Usage: node start.mjs [start|stop|restart|kill|urls|usage]");
  log("  start    - Start ngrok tunnels & update configs");
  log("  stop     - Stop ngrok and kill tunnel ports");
  log("  restart  - Kill ports, start dev server + ngrok, update envs");
  log("  kill     - Kill processes on ports 3000, 54321 and ngrok");
  log("  urls     - Show current ngrok tunnel URLs");
  log("  usage    - Show tunnel connection & request metrics");
}

main().catch(console.error);
