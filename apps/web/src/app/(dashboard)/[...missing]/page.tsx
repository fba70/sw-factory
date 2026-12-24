import { notFound } from "next/navigation";

/** An address no route matches still renders the dashboard's own 404, inside the shell, instead of the bare root page. */
export default function Missing() {
  notFound();
}
