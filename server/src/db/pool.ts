import pg from "pg";

// Reads a required env variable. The error names the variable, never its value,
// so connection strings never end up in logs.
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Add it to .env (see .env.example).`);
  }
  return value;
}

// Turns an error into a message that is safe to print.
// Network errors (they have a "syscall", like getaddrinfo) contain the database
// host name, which is part of the connection string, so we print only the code.
export function safeErrorMessage(error: unknown): string {
  const err = error as { message?: string; code?: string; syscall?: string };
  if (err.syscall) {
    return `Could not reach the database server (${err.code ?? "network error"}).`;
  }
  return err.message ?? String(error);
}

// A pool keeps a few open connections and reuses them for each query.
export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString });
}
