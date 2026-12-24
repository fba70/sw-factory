import { boardCard, inboxOf } from "@factory/core";
import { listBoard } from "@factory/db";
import type { Metadata } from "next";
import { InboxCursor, InboxKeys } from "@/components/inbox/inbox-keys";
import { InboxList } from "@/components/inbox/inbox-list";
import { InboxTitle } from "@/components/shell/inbox-title";
import { Page } from "@/components/shell/page";
import { requirePrincipal } from "../../../principal";
import { db } from "../../../services";
import { inboxPageTitle, pageTitle } from "@/lib/page-title";

/** The tab title carries the count from the first byte, so a direct load or reload needs no client patch. */
export async function generateMetadata(): Promise<Metadata> {
  await requirePrincipal();
  const now = new Date();
  const cards = (await listBoard(db().db, undefined, now)).map((row) => boardCard(row, now));
  return pageTitle(inboxPageTitle(inboxOf(cards, now).length));
}

export const dynamic = "force-dynamic";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ item?: string | string[] }> }) {
  await requirePrincipal();
  const { item } = await searchParams;
  return (
    <InboxCursor>
      <Page title="Inbox" summary={<InboxKeys />}>
        <InboxTitle />
        <InboxList initialItem={(Array.isArray(item) ? item[0] : item) ?? null} />
      </Page>
    </InboxCursor>
  );
}
