import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createConnection } from "net";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NGROK_CONFIG = resolve(__dirname, "ngrok.yml");

function parseNgrokTunnels(filePath) {
  const content = readFileSync(filePath, "utf-8");
  const lines = content.split("\n");
  const tunnels = [];
  let currentTunnel = null;

  for (const line of lines) {
    const tunnelMatch = line.match(/^  (\S+):$/);
    if (tunnelMatch) {
      currentTunnel = { name: tunnelMatch[1] };
      tunnels.push(currentTunnel);
      continue;
    }
    const addrMatch = line.match(/^    addr: (\d+)$/);
    if (addrMatch && currentTunnel) {
      currentTunnel.port = parseInt(addrMatch[1], 10);
    }
  }

  return tunnels.filter((t) => t.port);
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

async function main() {
  const tunnels = parseNgrokTunnels(NGROK_CONFIG);

  if (tunnels.length === 0) {
    console.log("[check] No tunnels found in ngrok.yml");
    process.exit(1);
  }

  console.log(`[check] Checking ${tunnels.length} tunnel(s) from ngrok.yml:\n`);

  const results = await Promise.all(
    tunnels.map(async (t) => ({
      ...t,
      listening: await checkPort(t.port),
    })),
  );

  let allOk = true;
  for (const t of results) {
    const status = t.listening ? "LISTENING" : "NOT LISTENING";
    const icon = t.listening ? "\u2713" : "\u2717";
    console.log(`  ${icon} ${t.name} \u2192 port ${t.port} (${status})`);
    if (!t.listening) allOk = false;
  }

  console.log("");
  if (allOk) {
    console.log("[check] All ports are listening");
  } else {
    const down = results.filter((t) => !t.listening);
    console.log(`[check] ${down.length} port(s) not listening:`);
    for (const t of down) {
      console.log(`       \u2717 ${t.name} needs port ${t.port}`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[check] Error:", err.message);
  process.exit(1);
});
