import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { Client, Pool } from "pg";
import { z } from "zod";

const fixture = z.object({
  actor: z.uuid(),
  owner: z.uuid(),
  request: z.uuid(),
  fingerprint: z.string().length(64),
  second_request: z.uuid(),
  second_fingerprint: z.string().length(64),
  other_owner: z.uuid(),
  other_request: z.uuid(),
  outside_actor: z.uuid(),
  coworker: z.uuid(),
  connection: z.strictObject({
    host: z.string().regex(/^\/tmp\/mcp-code-[a-z0-9_]+$/),
    port: z.number().int().min(49152).max(65535),
    user: z.literal("postgres"),
    database: z.literal("postgres"),
  }),
});
const operations = new Set([
  "admit_mcp_code_run",
  "read_mcp_code_run",
  "review_mcp_code_release_case",
  "finish_mcp_code_run",
  "list_context_release_cases",
  "read_context_release_case",
  "read_context_release_case_review",
  "review_context_release_case",
]);
type Fixture = z.infer<typeof fixture>;
type RPC = (
  name: string,
  params: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code: string } | null;
}>;

/** Own a fresh Unix-only cluster for one test. There is no database URL or remote fallback. */
export async function withReviewDatabase(
  run: (db: Fixture, admin: Pool, rpc: RPC) => Promise<void>,
) {
  const root = process.env.MCP_CODE_DATABASE_ROOT;
  if (
    !root ||
    !path.isAbsolute(root) ||
    Object.keys(process.env).some(key => /^(PG|SUPABASE_|DATABASE_URL|POSTGRES_)/.test(key))
  ) {
    throw new Error("Use a clean environment and the local database checkout.");
  }
  const child = spawn("python3", ["-B", path.join(root, "tests/mcp_code_fixture.py")], {
    cwd: root,
    env: { PATH: process.env.PATH, LC_ALL: "C", NODE_ENV: "test" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const stdout = createInterface({ input: child.stdout });
  let admin: Pool | undefined;
  try {
    const { value } = await stdout[Symbol.asyncIterator]().next();
    if (!value) throw new Error("The test cluster did not start");
    const db = fixture.parse(JSON.parse(value));
    const host = db.connection.host;
    const directory = lstatSync(host);
    if (
      !directory.isDirectory() ||
      directory.uid !== process.getuid?.() ||
      (directory.mode & 0o077) !== 0 ||
      !lstatSync(path.join(host, ".s.PGSQL." + db.connection.port)).isSocket()
    )
      throw new Error("Expected a private fixture socket");
    const connect = () =>
      new Client({ ...db.connection, ssl: false, connectionTimeoutMillis: 5000 });
    admin = new Pool({ ...db.connection, max: 2, ssl: false, connectionTimeoutMillis: 5000 });
    const result = await admin.query(
      "select current_setting('data_directory') as root, current_setting('listen_addresses') as network",
    );
    if (
      result.rows[0].network !== "" ||
      realpathSync(result.rows[0].root) !== realpathSync(path.join(host, "pg"))
    )
      throw new Error("Unexpected database target");

    const rpc: RPC = async (name, params) => {
      const keys = Object.keys(params);
      if (!operations.has(name) || keys.some(key => !/^p_[a-z_]+$/.test(key)))
        throw new Error("Unexpected RPC");
      const args = keys.map((key, i) => key + " => $" + (i + 1)).join(", ");
      const session = connect();
      try {
        await session.connect();
        await session.query("set role service_role");
        const { rows } = await session.query(
          "select public." + name + "(" + args + ") as result",
          Object.values(params),
        );
        return { data: rows[0].result, error: null };
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          !["23505", "42501", "40001", "22023"].includes(String(error.code))
        )
          throw error;
        return { data: null, error: { code: String(error.code) } };
      } finally {
        await session.end();
      }
    };
    await run(db, admin, rpc);
  } finally {
    stdout.close();
    try {
      await admin?.end();
    } finally {
      child.stdin.end();
      if ((await exited) !== 0) throw new Error("Database fixture did not exit cleanly");
    }
  }
}
