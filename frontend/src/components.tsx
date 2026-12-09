import { useEffect, useState, type ReactNode } from "react";
import { api, formatStatus, ok } from "./client";

export function useApi<T>(path: string | null, token: string, revision = 0) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError("");
    if (path) {
      api<T>(path, { token }).then(ok).then(value => {
        if (active) setData(value);
      }).catch((reason: Error) => {
        if (active) setError(reason.message);
      });
    }
    return () => { active = false; };
  }, [path, token, revision]);
  return { data, error };
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={"status " + status.toLowerCase()}>{formatStatus(status)}</span>;
}

export function ErrorMessage({ message }: { message: string }) {
  if (!message) return null;
  return <p className="error" role="alert">{message}</p>;
}

export function Json({ data }: { data: unknown }) {
  return <pre>{JSON.stringify(data, null, 2)}</pre>;
}

export function Details({ name, children }: { name: string; children: ReactNode }) {
  return <details><summary>{name}</summary>{children}</details>;
}
