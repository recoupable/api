import { once } from "node:events";
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import { NextRequest } from "next/server";
import * as ingestion from "../../app/api/ingestion/route.ts";
import * as mcp from "../../app/mcp/route.ts";

/** Adapt the actual route handlers to an ephemeral loopback server without a Next build. */
export async function serveLocalIngestion() {
  const server = createServer(async (req, res) => {
    try {
      const target = new URL(req.url, origin);
      const route = target.pathname === "/mcp" ? mcp : ingestion;
      if (
        target.origin !== origin ||
        !["GET", "POST"].includes(req.method) ||
        !["/api/ingestion", "/mcp"].includes(target.pathname)
      ) {
        res.writeHead(404).end();
        return;
      }
      const response = await route[req.method](
        new NextRequest(target, {
          method: req.method,
          headers: req.headers,
          body: req.method === "POST" ? await buffer(req) : undefined,
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    origin,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
