import type { Harness, Script } from "./demo-agent";

export type DemoJob = {
  title: string;
  repo: DemoRepo;
  harness: Harness;
  /** The composer's model label; absent keeps the harness default. */
  model?: string;
  script: Script;
};

/** A job whose turn asks for a PR. The seed opens it on the fake GitHub; `merge` lets the factory merge it. */
export type DemoPrJob = DemoJob & { pr: { number: number; files: Record<string, string>; checks: "green" | "running"; merge: boolean } };

export const DEMO_REPOS = ["acme/storefront", "acme/api", "acme/web"] as const;
export type DemoRepo = (typeof DEMO_REPOS)[number];
/** Repositories whose PRs wait for the owner's approval, so the Inbox has a PR to review. The rest merge on their own. */
export const TRIAL_REPOS: readonly DemoRepo[] = ["acme/web"];

const ask = (summary: string, text: string, options: string[]) => ({ stage: "waiting" as const, summary, question: { text, options } });

/** Turns that end on a question for the owner, or a reported failure. */
export const ENDING: DemoJob[] = [
  {
    title: "Add rate limiting to the public API",
    repo: "acme/api",
    harness: "claude",
    model: "Opus 5.5",
    script: {
      end: "end_turn",
      usd: 0.84,
      beats: [
        { stage: "investigating", summary: "Finding where requests enter the public API" },
        { search: "app.use(", output: "src/server.ts:18: app.use(cors())\nsrc/server.ts:19: app.use(authenticate)\nsrc/server.ts:21: app.use('/v1', v1Router)" },
        { read: "src/middleware/authenticate.ts", output: "export const authenticate: Middleware = async (req, res, next) => {\n  const key = req.header('x-api-key');" },
        { run: "rg -l 'router.get' src/routes/v1 | wc -l", output: "23" },
        { say: "There are 23 public routes behind one auth middleware, so a limiter fits right after authenticate. /v1/status and /v1/health take no key, though." },
        ask(
          "Rate limiting needs a decision on the limit key",
          "Should the limit apply per API key or per client IP? Partners share NAT egress IPs, but /v1/status is called without a key.",
          ["Per API key, IP for anonymous calls", "Per client IP only", "Per API key only"],
        ),
      ],
    },
  },
  {
    title: "Upgrade Next.js to 16.4",
    repo: "acme/web",
    harness: "claude",
    model: "Sonnet 5.5",
    script: {
      end: "end_turn",
      usd: 0.37,
      beats: [
        { stage: "investigating", summary: "Reading the 16.4 upgrade notes against our usage" },
        { run: "bun pm ls next", output: "acme-web@0.0.0\n└── next@16.2.3" },
        { search: "next/legacy/image", output: "14 files\nsrc/components/product/Gallery.tsx\nsrc/components/cart/LineItem.tsx\n…" },
        { say: "16.4 removes next/legacy/image, which 14 components still import. The rest of the upgrade is a version bump." },
        ask(
          "The image migration is bigger than the bump",
          "16.4 removes next/legacy/image, used in 14 files. Migrate them to next/image in this PR, or add a shim now and migrate in a follow-up?",
          ["Migrate all 14 in this PR", "Shim now, follow-up PR"],
        ),
      ],
    },
  },
  {
    title: "Migrate transactional emails to Resend",
    repo: "acme/api",
    harness: "codex",
    model: "GPT-6.2 Sol",
    script: {
      end: "end_turn",
      usd: 0.52,
      beats: [
        { stage: "investigating", summary: "Inventorying the Postmark templates and senders" },
        { search: "postmark", output: "src/email/send.ts:3: import { ServerClient } from 'postmark'\nsrc/email/templates/invoice.hbs\nsrc/email/templates/receipt.hbs\nsrc/email/templates/trial-ending.hbs" },
        { read: "src/email/templates/invoice.hbs", output: "{{> header brand=account.brand}}\n<p>Hi {{customer.firstName}},</p>" },
        { say: "All three templates use Handlebars partials for the header and the line-item table. Resend sends rendered HTML, so the partials need a new home." },
        ask(
          "The template format needs the owner's call",
          "Three Postmark templates use Handlebars partials. Rewrite them as React Email components, or keep the .hbs files and render them before sending?",
          ["Rewrite as React Email", "Keep Handlebars, render server-side"],
        ),
      ],
    },
  },
  {
    title: "Add integration tests for refunds",
    repo: "acme/api",
    harness: "codex",
    script: {
      end: "end_turn",
      usd: 0.29,
      beats: [
        { stage: "investigating", summary: "Setting up the refund integration suite" },
        { read: "test/integration/setup.ts", output: "const url = process.env.TEST_DATABASE_URL;\nif (!url) throw new Error('TEST_DATABASE_URL is not set');" },
        { run: "bun test test/integration/refunds.test.ts", output: "error: TEST_DATABASE_URL is not set\n      at test/integration/setup.ts:2:17\n0 pass, 1 fail" },
        { say: "The refund suite needs a Postgres database, and the recipe provides none. Add TEST_DATABASE_URL as a repository secret and retry." },
        { stage: "failed", summary: "The integration suite needs Postgres: the recipe sets no TEST_DATABASE_URL, so the refund tests cannot run here." },
      ],
    },
  },
];

const prBeats = (summary: string, beats: Script["beats"], pr: { title: string; body: string; interpretation: string }): Script["beats"] => [
  { stage: "investigating", summary },
  ...beats,
  { stage: "verifying", summary: "Running the affected tests" },
  { run: "bun test", output: " 214 pass\n 0 fail\nRan 214 tests across 38 files. [4.12s]" },
  { pr: { ...pr, assumptions: [] } },
  { say: "Done. The tests pass, and I asked for the PR." },
];

/** Turns that finish and ask for a PR: two merge on their own, one waits for review, one waits on its checks. */
export const PR_JOBS: DemoPrJob[] = [
  {
    title: "Paginate the /v1/orders endpoint",
    repo: "acme/api",
    harness: "claude",
    model: "Sonnet 5.5",
    pr: {
      number: 1284,
      checks: "green",
      merge: true,
      files: { "src/routes/v1/orders.ts": "export const PAGE_SIZE = 50;\n", "src/lib/cursor.ts": "export const encodeCursor = (id: string) => Buffer.from(id).toString('base64url');\n" },
    },
    script: {
      end: "end_turn",
      usd: 0.61,
      beats: prBeats(
        "Checking how clients page through orders today",
        [
          { read: "src/routes/v1/orders.ts", output: "const offset = Number(req.query.offset ?? 0);\nconst rows = await db.orders.findMany({ skip: offset, take: 500 });" },
          { edit: "src/routes/v1/orders.ts", oldText: "const rows = await db.orders.findMany({ skip: offset, take: 500 });\n", newText: "const rows = await db.orders.findMany({ cursor, take: PAGE_SIZE + 1, orderBy: { id: 'asc' } });\n" },
        ],
        {
          title: "Paginate /v1/orders with an opaque cursor",
          body: "Replaces offset paging on `/v1/orders` with a cursor. Pages hold 50 orders and return `next_cursor`.\n\n`offset` still works for one release and logs a deprecation warning.",
          interpretation: "Cursor pagination for /v1/orders, keeping offset for one release.",
        },
      ),
    },
  },
  {
    title: "Fix timezone bug in invoice due dates",
    repo: "acme/api",
    harness: "cursor",
    pr: { number: 1287, checks: "green", merge: true, files: { "src/invoices/due-date.ts": "export const dueDate = (issued: Date, days: number, tz: string) => addDays(startOfDayIn(issued, tz), days);\n" } },
    script: {
      end: "end_turn",
      usd: 0.33,
      beats: prBeats(
        "Reproducing the off-by-one due date for UTC+ accounts",
        [
          { run: "TZ=Asia/Tokyo bun test due-date", output: " ✗ due date lands 30 days after issue\n   expected 2026-01-14, received 2026-01-13" },
          { edit: "src/invoices/due-date.ts", oldText: "addDays(startOfDay(issued), days)\n", newText: "addDays(startOfDayIn(issued, account.timezone), days)\n" },
        ],
        { title: "Compute invoice due dates in the account's timezone", body: "Due dates used the server's day boundary, so accounts east of UTC saw them a day early.", interpretation: "Due dates follow the account's timezone." },
      ),
    },
  },
  {
    title: "Remove unused Lodash imports",
    repo: "acme/web",
    harness: "grok",
    model: "Grok 4.6",
    pr: { number: 862, checks: "green", merge: false, files: { "src/lib/format.ts": "export const titleCase = (s: string) => s.replace(/\\b\\w/g, (c) => c.toUpperCase());\n" } },
    script: {
      end: "end_turn",
      usd: 0.18,
      beats: prBeats(
        "Listing Lodash imports and their callers",
        [
          { run: "rg -c \"from 'lodash\" src | wc -l", output: "31" },
          { say: "29 of 31 imports are unused or have a native replacement. I kept lodash/merge in the CMS preview, which has no tests." },
          { edit: "src/lib/format.ts", oldText: "import { startCase } from 'lodash';\n", newText: "" },
        ],
        { title: "Drop 29 unused Lodash imports", body: "Removes unused Lodash imports and swaps the rest for native calls. `lodash/merge` stays in the CMS preview.", interpretation: "Remove dead Lodash imports without changing behavior." },
      ),
    },
  },
  {
    title: "Add CSV export to the orders dashboard",
    repo: "acme/web",
    harness: "codex",
    model: "GPT-6.2 Sol",
    pr: { number: 865, checks: "running", merge: false, files: { "src/app/orders/export.ts": "export const toCsv = (rows: Order[]) => [HEADER, ...rows.map(line)].join('\\n');\n" } },
    script: {
      end: "end_turn",
      usd: 0.47,
      beats: prBeats(
        "Reading the orders table and its filters",
        [
          { read: "src/app/orders/page.tsx", output: "<OrdersTable filters={filters} />" },
          { edit: "src/app/orders/page.tsx", oldText: "<OrdersTable filters={filters} />\n", newText: "<ExportButton filters={filters} />\n<OrdersTable filters={filters} />\n" },
        ],
        { title: "Export filtered orders as CSV", body: "Adds an Export button to the orders dashboard. The CSV follows the table's current filters.", interpretation: "Export what the table shows." },
      ),
    },
  },
];

const busy = (stage: "investigating" | "implementing" | "verifying", summary: string, beats: Script["beats"], run: string, usd: number): Script => ({
  end: "hang",
  usd,
  hangOn: { run },
  beats: [{ stage, summary }, ...beats],
});

/** Turns that stay running, so the board has work in every working column. */
export const RUNNING: DemoJob[] = [
  {
    title: "Upgrade Prisma to 7.2",
    repo: "acme/api",
    harness: "claude",
    model: "Sonnet 5.5",
    script: busy(
      "implementing",
      "Moving the schema to Prisma 7's driver adapters",
      [{ run: "bunx prisma --version", output: "prisma 6.9.0" }, { edit: "prisma/schema.prisma", oldText: 'provider = "prisma-client-js"\n', newText: 'provider = "prisma-client"\n' }],
      "bunx prisma validate",
      0.12,
    ),
  },
  {
    title: "Add dark mode to the settings page",
    repo: "acme/web",
    harness: "codex",
    script: busy(
      "implementing",
      "Moving the settings page onto the theme tokens",
      [{ edit: "src/app/settings/page.tsx", oldText: '<div className="bg-white text-gray-900">\n', newText: '<div className="bg-background text-foreground">\n' }],
      "bun run typecheck",
      0.21,
    ),
  },
  {
    title: "Cache product search results in Redis",
    repo: "acme/storefront",
    harness: "grok",
    script: busy(
      "implementing",
      "Adding a read-through cache around product search",
      [{ edit: "src/search/products.ts", oldText: "return db.search(query);\n", newText: "return cache.wrap(`search:${hash(query)}`, 300, () => db.search(query));\n" }],
      "bun test src/search",
      0.16,
    ),
  },
  {
    title: "Retry failed Stripe webhooks with backoff",
    repo: "acme/api",
    harness: "claude",
    model: "Opus 5.5",
    script: busy(
      "verifying",
      "Running the webhook suite against the new retry policy",
      [{ edit: "src/webhooks/stripe.ts", oldText: "await handle(event);\n", newText: "await retry(() => handle(event), { attempts: 5, backoffMs: 500 });\n" }],
      "bun test src/webhooks",
      0.43,
    ),
  },
];

const payBefore = `      <Button type="submit" disabled={submitting}>\n        Pay\n      </Button>\n`;
const payAfter = `      <Button type="submit" disabled={submitting || !ready} aria-busy={!ready}>\n        Pay\n      </Button>\n`;
const waitBefore = `  await page.waitForTimeout(500);\n  await page.getByRole("button", { name: "Pay" }).click();\n`;
const waitAfter = `  const pay = page.getByRole("button", { name: "Pay" });\n  await expect(pay).toBeEnabled();\n  await pay.click();\n`;
const plan = (done: number): [string, "pending" | "in_progress" | "completed"][] =>
  ["Reproduce the flake on WebKit", "Find the race in the payment step", "Gate Pay on the payment element", "Run the suite 20 times on WebKit"].map((step, i) => [step, i < done ? "completed" : i === done ? "in_progress" : "pending"]);

/** The hero: a Safari-only flake, found, fixed and under test when the screenshots are taken. */
export const HERO: DemoJob = {
  title: "Fix flaky checkout test on Safari",
  repo: "acme/storefront",
  harness: "claude",
  model: "Opus 5.5",
  script: {
    end: "hang",
    usd: 1.42,
    hangOn: { run: "bunx playwright test checkout --project=webkit --repeat-each=20", description: "Run the checkout suite 20 times on WebKit" },
    beats: [
      { stage: "investigating", summary: "Reproducing the Safari-only failure in checkout.spec.ts" },
      { plan: plan(0) },
      { read: "tests/e2e/checkout.spec.ts", output: `test("pays with a saved card", async ({ page }) => {\n${waitBefore}` },
      { run: "bunx playwright test checkout --project=webkit --repeat-each=10", output: "  7 passed, 3 failed\n  ✘ checkout › pays with a saved card\n    Timed out 5000ms waiting for getByText('Order confirmed')" },
      { say: "3 of 10 WebKit runs fail, all at the payment step. Chromium passes 10 of 10." },
      { plan: plan(1) },
      { search: "onReady", output: "src/components/checkout/PaymentStep.tsx:12: <PaymentElement onReady={() => setReady(true)} />" },
      { read: "src/components/checkout/PaymentStep.tsx", output: payBefore },
      { say: "Pay is enabled before the payment element fires onReady. Safari loads the Stripe iframe later, so the test clicks Pay too early and the click is dropped." },
      { plan: plan(2) },
      { stage: "implementing", summary: "Gating Pay on the payment element's ready event" },
      { edit: "src/components/checkout/PaymentStep.tsx", oldText: payBefore, newText: payAfter },
      { edit: "tests/e2e/checkout.spec.ts", oldText: waitBefore, newText: waitAfter },
      { run: "bun run typecheck", output: "$ tsc --noEmit\nDone in 6.8s" },
      { plan: plan(3) },
      { stage: "verifying", summary: "Running the checkout suite 20 times on WebKit" },
    ],
  },
};

/** Filed last, so they wait in Queued behind the running cap. */
export const QUEUED: DemoJob[] = [
  { title: "Translate checkout into German and French", repo: "acme/storefront", harness: "codex", script: { end: "end_turn", usd: 0, beats: [] } },
  { title: "Add an OpenAPI schema for the orders API", repo: "acme/api", harness: "claude", script: { end: "end_turn", usd: 0, beats: [] } },
];

const paymentStep = (button: string) => `import { PaymentElement } from "@stripe/react-stripe-js";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function PaymentStep({ submitting }: { submitting: boolean }) {
  const [ready, setReady] = useState(false);
  return (
    <section aria-labelledby="payment-heading">
      <h2 id="payment-heading">Payment</h2>
      <PaymentElement onReady={() => setReady(true)} />
${button}    </section>
  );
}
`;

const checkoutSpec = (pay: string) => `import { expect, test } from "@playwright/test";
import { addToCart, signIn } from "./helpers";

test("pays with a saved card", async ({ page }) => {
  await signIn(page, "shopper@acme.test");
  await addToCart(page, "trail-runner-2");
  await page.goto("/checkout");

${pay}
  await expect(page.getByText("Order confirmed")).toBeVisible();
});
`;

/** The hero's checkout before the agent's change: its scratch workspace starts from this commit. */
export const HERO_BASE: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "acme-storefront", private: true, scripts: { dev: "next dev", test: "bun test", "test:e2e": "playwright test" } }, null, 2)}\n`,
  "src/components/checkout/PaymentStep.tsx": paymentStep(payBefore),
  "tests/e2e/checkout.spec.ts": checkoutSpec(waitBefore),
  "tests/e2e/helpers.ts": `import type { Page } from "@playwright/test";\n\nexport async function signIn(page: Page, email: string) {\n  await page.goto(\`/sign-in?as=\${encodeURIComponent(email)}\`);\n}\n\nexport async function addToCart(page: Page, sku: string) {\n  await page.goto(\`/products/\${sku}\`);\n  await page.getByRole("button", { name: "Add to cart" }).click();\n}\n`,
};

/** The hero's working tree after its edits, written over the base so the Diff tab has the change. */
export const HERO_FILES: Record<string, string> = {
  "src/components/checkout/PaymentStep.tsx": paymentStep(payAfter),
  "tests/e2e/checkout.spec.ts": checkoutSpec(waitAfter),
  "src/components/checkout/PaymentStep.test.tsx": `import { render, screen } from "@testing-library/react";
import { expect, test } from "bun:test";
import { PaymentStep } from "./PaymentStep";

test("Pay stays disabled until the payment element is ready", () => {
  render(<PaymentStep submitting={false} />);
  expect(screen.getByRole("button", { name: "Pay" })).toBeDisabled();
});
`,
};
