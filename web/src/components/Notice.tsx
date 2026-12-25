// A clear box for things the user must notice: blocked dishes, a second yes, errors.
import type { ReactNode } from "react";

export function Notice({ tone, title, children }: { tone: "info" | "warning" | "danger"; title: string; children?: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <p className="notice-title">{title}</p>
      {children}
    </div>
  );
}
