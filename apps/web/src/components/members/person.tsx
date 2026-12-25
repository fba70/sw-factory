import type { Role } from "@factory/core";
import { LockIcon } from "lucide-react";
import type { ReactNode } from "react";
import { UserAvatar } from "@/components/user-avatar";

/** One person as Account and Members show them: avatar, the address in the sans face, and one muted line under it. */
export function Person({ email, note }: { email: string; note: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <UserAvatar name={email} />
      <div className="min-w-0">
        <p className="truncate font-medium text-sm">{email}</p>
        <p className="truncate text-muted-foreground text-xs">{note}</p>
      </div>
    </div>
  );
}

/** The role as plain text; the owner's carries a lock, since no one can change it. */
export function RoleMark({ role }: { role: Role }) {
  return (
    <span className="flex h-8 items-center gap-1.5 px-0.5 text-sm sm:h-7">
      {role === "owner" ? "Owner" : "Member"}
      {role === "owner" ? <LockIcon aria-label="Fixed" className="size-3 text-muted-foreground" /> : null}
    </span>
  );
}
