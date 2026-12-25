"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { returnPath } from "@/lib/return-path";
import { auth } from "../../auth";
import { db } from "../../services";
import { requestCode, signInWithCode, WAIT_MINUTES } from "../../sign-in";

export type SignInState = { step: "email" | "code"; email: string; error: string | null };

const LIMITED = `Too many tries. Wait ${WAIT_MINUTES} minutes, then try again.`;

const WRONG = {
  wrong_code: "That code is not right. Check it, or ask for a new one.",
  expired: "That code has expired. Ask for a new one.",
  spent: "That code was tried too many times. Ask for a new one.",
  limited: LIMITED,
} as const;

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.slice(0, 300) : "";
};

export async function askForCode(_previous: SignInState, form: FormData): Promise<SignInState> {
  const email = text(form, "email").trim();
  const result = await requestCode(auth(), db().db, { email, headers: await headers() });
  switch (result) {
    case "requested":
      return { step: "code", email, error: null };
    case "bad_email":
      return { step: "email", email, error: "That is not an email address." };
    case "limited":
      return { step: "email", email, error: LIMITED };
  }
}

export async function enterCode(_previous: SignInState, form: FormData): Promise<SignInState> {
  const email = text(form, "email").trim();
  const result = await signInWithCode(auth(), db().db, { email, code: text(form, "code"), headers: await headers() });
  if (result.kind === "signed_in") redirect(returnPath(form.get("next")) ?? "/");
  if (result.kind === "refused") redirect(`/sign-in/error?error=${encodeURIComponent(result.reason)}`);
  return { step: "code", email, error: WRONG[result.kind] };
}
