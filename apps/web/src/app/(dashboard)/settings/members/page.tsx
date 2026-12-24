import { OWNER_LOGIN_SETTING } from "@factory/core";
import { listMembers, type MemberRow, newestActivity, ownerBoundAt, resolveActors } from "@factory/db";
import { MailIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActivityLive } from "@/components/activity/activity-live";
import { InviteActions, InviteForm, InviteLinks, MemberMenu, SeatList, SeatRow } from "@/components/members/member-forms";
import { SettingsHeader } from "@/components/kit/settings";
import { LocalTime } from "@/components/local-time";
import { settingsSection } from "@/components/settings/sections";
import { Person, RoleMark } from "@/components/members/person";
import { Badge } from "@/components/ui/badge";
import { authConfig } from "../../../../auth";
import { requireCan } from "../../../../principal";
import { db } from "../../../../services";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Members", "Settings");

export const dynamic = "force-dynamic";

const DateOnly = ({ at }: { at: Date }) => <LocalTime iso={at.toISOString()} format="date" />;

const grid = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8rem_6.5rem_2rem]";

/** A list of seats under People with access: its h3 is at the size of the section's own heading, so it reads as a peer list, not a footnote. */
function SubList({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <>
      <h3 className="mt-3 flex items-center gap-1.5 font-medium text-sm">
        {title}
        <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
      </h3>
      <div className="overflow-hidden rounded-xl border bg-card">{children}</div>
    </>
  );
}

function PendingRow({ row, inviter, now }: { row: MemberRow; inviter: string; now: Date }) {
  const expired = row.state === "invited" && row.expiresAt !== null && row.expiresAt <= now;
  const removed = row.state === "removed";
  return (
    <SeatRow login={row.login} state={row.state}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed text-muted-foreground">
            <MailIcon className="size-3.5" />
          </span>
          <div className="min-w-0">
            <p className="flex min-w-0 items-center gap-2 font-medium text-sm">
              <span className="truncate">{row.githubLogin ?? row.login}</span>
              {expired ? (
                <Badge size="sm" variant="warning">
                  Invite expired
                </Badge>
              ) : null}
            </p>
            <p className="truncate text-muted-foreground text-xs tabular-nums">
              {removed && row.removedAt ? (
                <>
                  {row.joinedAt ? "Removed" : "Invite revoked"} <DateOnly at={row.removedAt} />
                </>
              ) : (
                <>
                  Invited <DateOnly at={row.invitedAt} /> by {inviter}
                </>
              )}
            </p>
          </div>
        </div>
        <InviteActions login={row.login} version={row.version} removed={removed} />
      </div>
    </SeatRow>
  );
}

export default async function MembersPage() {
  await requireCan("manage_members");
  const rows = await listMembers(db().db);
  const ownerSince = await ownerBoundAt(db().db);
  const inviters = await resolveActors(db().db, [...new Set(rows.map((row) => row.invitedBy))]);
  const owner = authConfig(process.env).ownerLogin?.trim();
  const now = new Date();
  const active = rows.filter((row) => row.state === "active");
  const pending = rows.filter((row) => row.state === "invited");
  const removed = rows.filter((row) => row.state === "removed");
  const people = active.length + (owner ? 1 : 0);
  const { label, description } = settingsSection("/settings/members");
  const newest = await newestActivity(db().db);
  return (
    <InviteLinks>
      {/* Seat facts are activity, so a revoke or a join in another tab shows here without a reload. */}
      <ActivityLive newest={newest} />
      <SettingsHeader title={label} description={description} />
      <section className="flex flex-col gap-3">
        <div>
          <h2 className="font-medium text-sm">Invite people</h2>
          <p className="text-pretty text-muted-foreground text-sm">They sign in with GitHub through the link, once, within seven days. A new invite for the same login replaces its link.</p>
        </div>
        <InviteForm />
      </section>
      <section aria-labelledby="people-with-access" className="flex flex-col gap-3">
        <div>
          <h2 id="people-with-access" className="font-medium text-sm">
            People with access
          </h2>
          <p className="text-muted-foreground text-sm tabular-nums">
            {people} {people === 1 ? "person has" : "people have"} access.
          </p>
        </div>
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="hidden grid-cols-[minmax(0,1fr)_8rem_6.5rem_2rem] items-center gap-4 border-b px-4 py-2.5 font-medium text-muted-foreground text-xs sm:grid">
            <span>GitHub login</span>
            <span>Role</span>
            <span>Joined</span>
            <span className="sr-only">Actions</span>
          </div>
          <SeatList label="People with access">
            {owner ? (
              <SeatRow key={`owner:${owner}`} login={owner.toLowerCase()} state="owner">
                <div className={grid}>
                  <Person login={owner} note={<span title={`Set by ${OWNER_LOGIN_SETTING}`}>Factory owner</span>} />
                  <div className="col-start-1 row-start-2 flex items-center gap-3 ps-11 sm:col-start-auto sm:row-start-auto sm:ps-0">
                    <RoleMark role="owner" />
                    <span className="text-muted-foreground text-xs tabular-nums sm:hidden">{ownerSince ? <>Joined <DateOnly at={ownerSince} /></> : null}</span>
                  </div>
                  <span className="hidden text-muted-foreground text-sm tabular-nums sm:block">{ownerSince ? <DateOnly at={ownerSince} /> : null}</span>
                  <span aria-hidden className="col-start-2 row-start-1 size-8 sm:col-start-auto sm:row-start-auto sm:size-7" />
                </div>
              </SeatRow>
            ) : null}
            {active.map((row) => (
              <SeatRow key={row.login} login={row.login} state={row.state}>
                <div className={grid}>
                  <Person login={row.githubLogin ?? row.login} note={<>Invited by {inviters[row.invitedBy] ?? row.invitedBy}</>} />
                  <div className="col-start-1 row-start-2 flex items-center gap-3 ps-11 sm:col-start-auto sm:row-start-auto sm:ps-0">
                    <RoleMark role="member" />
                    <span className="text-muted-foreground text-xs tabular-nums sm:hidden">{row.joinedAt ? <>Joined <DateOnly at={row.joinedAt} /></> : null}</span>
                  </div>
                  <span className="hidden text-muted-foreground text-sm tabular-nums sm:block">{row.joinedAt ? <DateOnly at={row.joinedAt} /> : null}</span>
                  <MemberMenu login={row.login} version={row.version} />
                </div>
              </SeatRow>
            ))}
          </SeatList>
        </div>
        <SubList title="Invites" count={pending.length}>
          <SeatList label="Invites">
            {pending.map((row) => (
              <PendingRow key={row.login} row={row} inviter={inviters[row.invitedBy] ?? row.invitedBy} now={now} />
            ))}
          </SeatList>
          {pending.length === 0 ? <p className="px-4 py-6 text-center text-muted-foreground text-sm">No invites waiting.</p> : null}
        </SubList>
        {removed.length > 0 ? (
          <SubList title="Revoked and removed" count={removed.length}>
            <SeatList label="Revoked and removed">
              {removed.map((row) => (
                <PendingRow key={row.login} row={row} inviter={inviters[row.invitedBy] ?? row.invitedBy} now={now} />
              ))}
            </SeatList>
          </SubList>
        ) : null}
      </section>
    </InviteLinks>
  );
}
